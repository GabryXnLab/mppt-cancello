//! Azioni (ARCHITETTURA §5 e §6): `POST /actions/plan`, `POST /actions/{plan}/apply`, `GET /actions`, `POST /raw`.
//! Il nucleo (piano, guardie, esecuzione, registro) sta in `control`; qui i piani aspettano in memoria, si applicano
//! una volta sola, e ogni passo esce sullo stream (`action`) e, da `danger` in su, sui canali di notifica.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, RwLock};

use ampinvt::registry::{Class, Limits};
use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{link_name, AppState};
use crate::auth::{Principal, Role};
use crate::control::execute::{execute, Report, Runner};
use crate::control::flow::MacroFlow;
use crate::control::guard::{check, Origin, Site, State as GuardState};
use crate::control::plan::{plan as make_plan, Ask, Ctx, Plan};
use crate::control::site::{Proposal, SiteChange, SiteSettings};
use crate::control::{timed, Refusal};
use crate::link::bus::BusHandle;
use crate::link::state::Status;
use crate::notify::{Notice, Priority};
use crate::poll::{unix_now, Poller};
use crate::store::ActionRow;

/// Un piano scaduto resta in mappa per dare `409 expired` invece di `404`.
pub(super) const KEEP_EXPIRED_S: i64 = 600;
const LIST_DEFAULT: u32 = 50;
const LIST_MAX: u32 = 500;

pub(super) struct Entry {
    pub(super) plan: Plan,
    pub(super) used: bool,
    /// Piano `site` (be-81): il cambio controllato, niente passi sul bus.
    pub(super) site: Option<Proposal>,
}

/// Piani in attesa e impostazioni di sito (modulo + app, be-81).
#[derive(Default)]
pub struct Control {
    plans: Mutex<HashMap<String, Entry>>,
    /// Un apply alla volta: le guardie (bilanci, intervallo del carico) leggono il registro dopo il precedente.
    applying: Arc<tokio::sync::Mutex<()>>,
    /// Macro in corso (una alla volta per id: il bus è uno solo).
    running: Mutex<HashSet<String>>,
    /// Letta da guardie, piani, automazioni e poller a ogni uso; la scrive solo un piano `site`.
    pub site_settings: Arc<RwLock<SiteSettings>>,
    /// Ultimo `B1` letto da `/device/info`: istante e frame (be-80).
    pub(super) device_info: Mutex<Option<(i64, Vec<u8>)>>,
}

impl Control {
    pub fn new(site: SiteSettings) -> Self {
        Self {
            plans: Mutex::default(),
            applying: Arc::default(),
            running: Mutex::default(),
            site_settings: Arc::new(RwLock::new(site)),
            device_info: Mutex::default(),
        }
    }

    pub(super) fn settings(&self) -> std::sync::RwLockReadGuard<'_, SiteSettings> {
        self.site_settings.read().expect("sito avvelenato")
    }

    /// Interblocchi e durate massime in vigore.
    pub fn site(&self) -> Site {
        self.settings().site()
    }

    /// Limiti della batteria in vigore.
    pub fn limits(&self) -> Limits {
        self.settings().limits()
    }

    /// Segna la macro `id` in corso; `None` se lo è già. Il segno cade quando la guardia esce di scena.
    fn begin_macro(self: &Arc<Self>, id: &str) -> Option<RunGuard> {
        self.running
            .lock()
            .expect("macro avvelenate")
            .insert(id.to_owned())
            .then(|| RunGuard {
                control: self.clone(),
                id: id.to_owned(),
            })
    }

    pub(super) fn plans(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.plans.lock().expect("piani avvelenati")
    }
}

/// Una macro in corso (`Control::begin_macro`).
pub(super) struct RunGuard {
    control: Arc<Control>,
    id: String,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        if let Ok(mut r) = self.control.running.lock() {
            r.remove(&self.id);
        }
    }
}

pub(super) fn problem_code(status: StatusCode, title: &str, code: &str, detail: &str) -> Response {
    let body = json!({"type": "about:blank", "title": title, "status": status.as_u16(),
        "code": code, "detail": detail});
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        body.to_string(),
    )
        .into_response()
}

/// Rifiuto del nucleo → risposta: 403 ruolo e accesso (`recent`, `aal2`, …), 409 piano scaduto o stato cambiato,
/// 410 già applicato, 428 conferma mancante, 503 collegamento, identità da confermare o `B2` non pronti,
/// 400 richiesta, 422 interblocchi e bilanci.
pub(super) fn refuse(r: &Refusal) -> Response {
    let status = match r.code {
        "role" | "no_role" | "recent" | "aal2" | "user_only" | "actor" => StatusCode::FORBIDDEN,
        "expired" | "settings_changed" | "busy" => StatusCode::CONFLICT,
        "used" => StatusCode::GONE,
        "confirm" | "phrase" => StatusCode::PRECONDITION_REQUIRED,
        "link" | "identity" | "stale_settings" => StatusCode::SERVICE_UNAVAILABLE,
        "unknown" | "timed_only" | "not_timed" | "limits" | "empty" | "forbidden" | "duration"
        | "bad_request" => StatusCode::BAD_REQUEST,
        _ => StatusCode::UNPROCESSABLE_ENTITY,
    };
    problem_code(status, "azione rifiutata", r.code, &r.detail)
}

fn auth(e: crate::auth::AuthError) -> Response {
    e.into()
}

pub(super) fn class_str(c: Class) -> &'static str {
    match c {
        Class::Safe => "safe",
        Class::Caution => "caution",
        Class::Danger => "danger",
        Class::Critical => "critical",
    }
}

fn hex(b: &[u8]) -> String {
    b.iter()
        .map(|x| format!("{x:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_hex(s: &str) -> Result<Vec<u8>, Refusal> {
    let bad = || Refusal::new("bad_request", "hex: byte esadecimali separati da spazi");
    let digits: Vec<char> = s.chars().filter(|c| !c.is_whitespace()).collect();
    if !digits.len().is_multiple_of(2) {
        return Err(bad());
    }
    digits
        .chunks(2)
        .map(|p| u8::from_str_radix(&p.iter().collect::<String>(), 16).map_err(|_| bad()))
        .collect()
}

/// O `steps` (comandi e scritture sul regolatore) o `site` (impostazioni di sito, be-81), non entrambi.
#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct PlanBody {
    #[serde(default)]
    steps: Vec<StepBody>,
    #[serde(default)]
    site: Option<SiteChange>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum StepBody {
    Command {
        key: String,
        #[serde(default)]
        duration_s: Option<i64>,
    },
    Write {
        key: String,
        value: i64,
    },
    /// Ora locale del servizio nel fuso `tz`.
    Clock,
}

fn clock_ask(tz: &str, now: i64) -> Result<Ask, Refusal> {
    let err = |e: &dyn std::fmt::Display| Refusal::new("bad_request", format!("orologio: {e}"));
    let zone = TimeZone::get(tz).map_err(|e| err(&e))?;
    let t = Timestamp::from_second(now)
        .map_err(|e| err(&e))?
        .to_zoned_datetime(zone);
    Ok(Ask::Clock {
        year: u8::try_from(t.year().rem_euclid(100)).expect("due cifre"),
        month: u8::try_from(t.month()).expect("1..=12"),
        day: u8::try_from(t.day()).expect("1..=31"),
        hour: u8::try_from(t.hour()).expect("0..=23"),
        minute: u8::try_from(t.minute()).expect("0..=59"),
    })
}

pub(super) fn plan_json(p: &Plan) -> Value {
    json!({
        "id": p.id,
        "actor": p.actor,
        "created": p.created,
        "expires": p.expires,
        "class": class_str(p.class),
        "requires": {
            "role": p.requires.role.as_str(),
            "confirm": p.requires.confirm,
            "phrase": p.requires.phrase,
            "recent": p.requires.recent,
            "aal2": p.requires.aal2,
        },
        "phrase": p.phrase,
        "warnings": p.warnings,
        "flow": p.flow,
        "steps": p.steps.iter().map(|s| json!({
            "key": s.key,
            "class": class_str(s.class),
            "frame": hex(&s.frame),
            "before": s.before,
            "after": s.after,
            "duration_s": s.duration_s,
        })).collect::<Vec<_>>(),
    })
}

/// Pianifica `asks` per `p` e conserva il piano. `min` è il ruolo minimo per pianificare.
pub(super) fn create(st: &AppState, p: &Principal, asks: &[Ask], min: Role, now: i64) -> Response {
    create_flow(st, p, asks, None, min, now)
}

/// Come `create`, con il flusso di una macro.
pub(super) fn create_flow(
    st: &AppState,
    p: &Principal,
    asks: &[Ask],
    flow: Option<MacroFlow>,
    min: Role,
    now: i64,
) -> Response {
    if let Err(e) = p.require(min) {
        return auth(e);
    }
    let Some(settings) = st.poller().and_then(|p| p.snapshot(now).settings) else {
        return refuse(&Refusal::new(
            "stale_settings",
            "impostazioni non ancora lette dal regolatore",
        ));
    };
    let actor = p.actor();
    let mut plan = match make_plan(
        asks,
        &Ctx {
            settings: &settings,
            limits: &st.control.limits(),
            actor: &actor,
            now,
        },
    ) {
        Ok(plan) => plan,
        Err(r) => return refuse(&r),
    };
    plan.flow = flow;
    // Chi non potrà applicare il piano lo sa subito (il ruolo del piano è quello della classe più alta).
    if let Err(e) = p.require(plan.requires.role) {
        return auth(e);
    }
    let body = plan_json(&plan);
    let mut plans = st.control.plans();
    plans.retain(|_, e| e.plan.expires + KEEP_EXPIRED_S > now);
    plans.insert(
        plan.id.clone(),
        Entry {
            plan,
            used: false,
            site: None,
        },
    );
    Json(body).into_response()
}

fn bad(detail: &str) -> Response {
    refuse(&Refusal::new("bad_request", detail))
}

/// `{"steps":[{"type":"command","key":"backlight"}, {"type":"write","key":"delay_on","value":5}, {"type":"clock"}]}`.
pub async fn plan(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    let Ok(b) = serde_json::from_slice::<PlanBody>(&body) else {
        return bad("serve {\"steps\":[{\"type\":\"command|write|clock\", …}]} o {\"site\":{\"set\":{…},\"reset\":[…]}}");
    };
    let now = unix_now();
    if let Some(change) = b.site {
        if !b.steps.is_empty() {
            return bad("`steps` e `site` non vanno nello stesso piano");
        }
        return super::site::create(&st, &p, &change, now);
    }
    let mut asks = Vec::with_capacity(b.steps.len());
    for s in b.steps {
        asks.push(match s {
            StepBody::Command { key, duration_s } => Ask::Command { key, duration_s },
            StepBody::Write { key, value } => Ask::Write { key, value },
            StepBody::Clock => match clock_ask(&st.tz, now) {
                Ok(a) => a,
                Err(r) => return refuse(&r),
            },
        });
    }
    create(&st, &p, &asks, Role::Operator, now)
}

/// Console di frame (§6.2): `{"hex":"01 B3 01 00 00 00 00 B5"}` → piano `critical` da applicare come gli altri.
/// I vietati (`DE`, `D0 11`, `D0 0A`, indirizzo ≠ 1) li rifiuta il codec: niente va sul bus.
pub async fn raw(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    #[derive(Deserialize)]
    struct B {
        hex: String,
    }
    let Ok(b) = serde_json::from_slice::<B>(&body) else {
        return bad("serve {\"hex\":\"01 B3 01 00 00 00 00 B5\"}");
    };
    let bytes = match parse_hex(&b.hex) {
        Ok(v) => v,
        Err(r) => return refuse(&r),
    };
    create(&st, &p, &[Ask::Raw { bytes }], Role::Admin, unix_now())
}

#[derive(Deserialize, Default, utoipa::ToSchema)]
pub(crate) struct ApplyBody {
    #[serde(default)]
    pub(super) confirm: bool,
    #[serde(default)]
    pub(super) phrase: Option<String>,
}

/// Mezzanotte locale del giorno di `now`: i bilanci delle guardie sono «di oggi».
fn day_start(tz: &str, now: i64) -> i64 {
    TimeZone::get(tz)
        .ok()
        .zip(Timestamp::from_second(now).ok())
        .and_then(|(z, t)| t.to_zoned_datetime(z).start_of_day().ok())
        .map_or(now - now.rem_euclid(86_400), |z| z.timestamp().as_second())
}

/// Conferma semplice o frase, secondo la classe del piano.
pub(super) fn confirmed(pl: &Plan, ab: &ApplyBody) -> Result<(), Refusal> {
    match (&pl.phrase, pl.requires.confirm) {
        (Some(ph), _) if ab.phrase.as_deref() != Some(ph) => Err(Refusal::new(
            "phrase",
            format!("ridigita la frase di conferma: «{ph}»"),
        )),
        (None, true) if !ab.confirm => Err(Refusal::new("confirm", "serve \"confirm\": true")),
        _ => Ok(()),
    }
}

async fn guard_state(
    st: &AppState,
    now: i64,
    settings_age_s: Option<i64>,
) -> Result<GuardState, Response> {
    let store = st.store.clone();
    let since = day_start(&st.tz, now);
    let b = tokio::task::spawn_blocking(move || {
        store
            .lock()
            .map_err(|_| "archivio avvelenato".to_string())?
            .action_budget(since)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r)
    .map_err(|e| {
        problem_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            "store",
            &e,
        )
    })?;
    Ok(GuardState {
        link_online: st.link.status() == Status::Online,
        identity_ok: st.link.identity_ok(),
        settings_age_s,
        writes_today: b.writes,
        writes_total_today: b.writes_total,
        automation_today: b.automation,
        last_load_switch: b.last_load_switch,
        automation_paused: false,
    })
}

pub async fn apply(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    apply_at(&st, &p, &id, &body, unix_now()).await
}

pub(super) async fn apply_at(
    st: &AppState,
    p: &Principal,
    id: &str,
    body: &[u8],
    now: i64,
) -> Response {
    let ab: ApplyBody = if body.iter().all(u8::is_ascii_whitespace) {
        ApplyBody::default()
    } else if let Ok(b) = serde_json::from_slice(body) {
        b
    } else {
        return bad("serve {\"confirm\":true,\"phrase\":\"…\"}");
    };
    if let Err(e) = p.require(Role::Operator) {
        return auth(e);
    }
    // Un piano `site` non tocca il bus: niente collegamento né `B2`.
    if st.control.plans().get(id).is_some_and(|e| e.site.is_some()) {
        return super::site::apply(st, p, id, &ab, now);
    }
    let turn = st.control.applying.clone().lock_owned().await;
    let Some(poller) = st.poller() else {
        return refuse(&Refusal::new("link", "nessun collegamento con l'Elfin"));
    };
    let snap = poller.snapshot(now);
    let gs = match guard_state(st, now, snap.settings_age_s).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let Some(settings) = snap.settings else {
        return refuse(&Refusal::new("stale_settings", "impostazioni non lette"));
    };
    // Un solo passaggio sotto la mappa: validità, conferma, guardie e «usato» non si separano, così due apply
    // concorrenti non eseguono lo stesso piano due volte.
    let (plan, guard) = {
        let mut plans = st.control.plans();
        let Some(e) = plans.get_mut(id) else {
            return problem_code(
                StatusCode::NOT_FOUND,
                "piano sconosciuto",
                "unknown_plan",
                "nessun piano con questo id (mai creato o dimenticato)",
            );
        };
        if e.used {
            return refuse(&Refusal::new("used", "piano già applicato: ripianifica"));
        }
        let pl = &e.plan;
        let ok = pl
            .still_valid(&p.actor(), &settings, now)
            .and_then(|()| confirmed(pl, &ab))
            .and_then(|()| {
                check(
                    pl,
                    &Origin::Api(p),
                    &gs,
                    &st.control.site(),
                    &settings,
                    now,
                    st.auth.require_aal2,
                )
            });
        if let Err(r) = ok {
            return refuse(&r);
        }
        let guard = match &e.plan.flow {
            Some(f) => match st.control.begin_macro(&f.id) {
                Some(g) => Some(g),
                None => {
                    return refuse(&Refusal::new(
                        "busy",
                        "la macro è già in corso: aspetta che finisca",
                    ))
                }
            },
            None => None,
        };
        e.used = true;
        (e.plan.clone(), guard)
    };
    let Some(bus) = st.link.bus().filter(|b| !b.is_closed()) else {
        return refuse(&Refusal::new("link", "collegamento con l'Elfin chiuso"));
    };
    if plan.flow.is_some() {
        return super::macros::spawn_run(st, plan, bus, poller, guard);
    }
    // In un compito suo: se il client si stacca axum lascia cadere l'handler, ma il comando è già sul bus e
    // registro, ritorno a tempo e avvisi devono arrivare in fondo.
    let st = st.clone();
    let task = tokio::spawn(async move {
        let _turn = turn;
        run_plan(&st, &plan, &bus, &poller).await
    });
    task.await.unwrap_or_else(|e| {
        problem_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            "apply",
            &e.to_string(),
        )
    })
}

async fn run_plan(st: &AppState, plan: &Plan, bus: &BusHandle, poller: &Poller) -> Response {
    let run = Runner {
        bus,
        store: &st.store,
        poller: Some(poller),
        origin: "api",
    };
    let report = execute(plan, &run, unix_now).await;
    let armed = timed::arm(&st.store, plan, &report, unix_now());
    publish(st, plan, &report);
    notify(st, plan, &report);
    Json(json!({
        "plan_id": plan.id,
        "state": report.state.as_str(),
        "steps": report.steps.iter().map(|s| json!({
            "key": s.key,
            "state": s.state.as_str(),
            "detail": s.detail,
            "rx": s.rx.as_deref().map(hex),
            "observed": s.observed,
            "action_id": s.action_id,
        })).collect::<Vec<_>>(),
        "timed": armed,
    }))
    .into_response()
}

/// Un evento `action` per passo (anche i saltati).
pub(super) fn publish(st: &AppState, plan: &Plan, report: &Report) {
    for (i, (s, r)) in plan.steps.iter().zip(&report.steps).enumerate() {
        st.events.publish(
            "action",
            &json!({
                "plan_id": plan.id,
                "action_id": r.action_id,
                "step": i,
                "actor": plan.actor,
                "key": r.key,
                "class": class_str(s.class),
                "state": r.state.as_str(),
                "detail": r.detail,
                "ts": unix_now(),
            }),
        );
    }
}

/// Da `danger` in su la riga esce anche sui canali di notifica (§6 punto 5).
pub(super) fn notify(st: &AppState, plan: &Plan, report: &Report) {
    let priority = match plan.class {
        Class::Safe | Class::Caution => return,
        Class::Danger => Priority::High,
        Class::Critical => Priority::Urgent,
    };
    let keys: Vec<&str> = plan.steps.iter().map(|s| s.key.as_str()).collect();
    let notice = Notice {
        key: format!("action-{}", plan.id),
        priority,
        title: format!(
            "Azione {} di {}: {}",
            class_str(plan.class),
            plan.actor,
            keys.join(", ")
        ),
        body: report
            .steps
            .iter()
            .map(|s| format!("{}: {} {}", s.key, s.state.as_str(), s.detail))
            .collect::<Vec<_>>()
            .join("\n"),
    };
    let n = st.notifier.clone();
    tokio::task::spawn_blocking(move || {
        if let Err(e) = n.send(&notice) {
            eprintln!("avviso dell'azione non registrato: {e}");
        }
    });
}

fn row_json(r: &ActionRow) -> Value {
    json!({
        "id": r.id, "ts": r.ts, "plan_id": r.plan_id, "step": r.step, "actor": r.actor, "origin": r.origin,
        "kind": r.kind, "key": r.key, "class": r.class, "tx": r.tx_hex, "rx": r.rx_hex,
        "before": r.before, "after": r.after, "observed": r.observed, "duration_s": r.duration_s,
        "state": r.state, "detail": r.detail,
    })
}

fn qparam<'a>(raw: &'a Option<String>, key: &str) -> Option<&'a str> {
    raw.as_deref()?
        .split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))
}

const KINDS: [&str; 5] = ["command", "write", "clock", "raw", "site"];
const STATES: [&str; 5] = ["applied", "unverified", "rejected", "failed", "skipped"];

/// `GET /actions?kind=&state=&limit=`: ultime righe del registro, dalla più recente.
pub async fn list(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return auth(e);
    }
    let pick = |name: &str, allowed: &[&str]| -> Result<Option<String>, Response> {
        match qparam(&q, name) {
            None | Some("") => Ok(None),
            Some(v) if allowed.contains(&v) => Ok(Some(v.to_owned())),
            Some(v) => Err(bad(&format!("{name}: `{v}` sconosciuto"))),
        }
    };
    let (kind, state) = match (pick("kind", &KINDS), pick("state", &STATES)) {
        (Ok(k), Ok(s)) => (k, s),
        (Err(r), _) | (_, Err(r)) => return r,
    };
    let limit = qparam(&q, "limit")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(LIST_DEFAULT)
        .clamp(1, LIST_MAX);
    let store = st.store.clone();
    let rows = tokio::task::spawn_blocking(move || {
        store
            .lock()
            .map_err(|_| "archivio avvelenato".to_string())?
            .actions_filtered(kind.as_deref(), state.as_deref(), limit)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    match rows {
        Ok(rows) => Json(json!({
            "items": rows.iter().map(row_json).collect::<Vec<_>>(),
            "link": link_name(st.link.status()),
        }))
        .into_response(),
        Err(e) => problem_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            "store",
            &e,
        ),
    }
}

/// `GET /actions/{id}` (be-79): una riga del registro, con i frame `tx`/`rx` in hex.
pub async fn one(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return auth(e);
    }
    let Ok(id) = id.parse::<i64>() else {
        return bad("l'id di un'azione è un intero");
    };
    let store = st.store.clone();
    let row = tokio::task::spawn_blocking(move || {
        store
            .lock()
            .map_err(|_| "archivio avvelenato".to_string())?
            .action(id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    match row {
        Ok(Some(r)) => Json(row_json(&r)).into_response(),
        Ok(None) => problem_code(
            StatusCode::NOT_FOUND,
            "non trovato",
            "not_found",
            &format!("nessuna azione con id {id}"),
        ),
        Err(e) => problem_code(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            "store",
            &e,
        ),
    }
}

#[cfg(test)]
pub(crate) mod tests;
