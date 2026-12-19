//! Macro (ARCHITETTURA §5 e §8): CRUD `/macros`, `enable|disable`, `dry-run`, `runs`, `POST /macros/{id}/plan`.
//! Lettura da viewer; creare, cambiare e cancellare da operator; accendere (cioè farle usare alle regole) da admin, e
//! una modifica di un operator la lascia spenta. L'avvio passa dal piano: la classe è quella del passo più alto e
//! valgono ruoli e conferme di `actions::create_flow`; si applica con `POST /actions/{plan}/apply`, che qui risponde
//! `202` e lascia correre la macro (le attese arrivano a 10 minuti): i passi escono sullo stream e nel registro
//! delle azioni, l'esito finale in `GET /macros/{id}/runs`.

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use jiff::tz::TimeZone;
use serde_json::{json, Map, Value};

use super::actions::{create_flow, notify as notify_plan, plan_json, publish, refuse, RunGuard};
use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::auto::macros::Macro;
use crate::control::execute::Runner;
use crate::control::flow::{run_flow, FlowEnv, Item};
use crate::control::plan::{plan as make_plan, Ctx, Plan};
use crate::control::{timed, Refusal};
use crate::link::bus::BusHandle;
use crate::notify::{Notice, Priority};
use crate::poll::{unix_now, Poller};
use crate::store::{MacroRow, RunRow, Store, StoreError};

const RUNS_DEFAULT: u32 = 50;
const RUNS_MAX: u32 = 500;

fn err(status: StatusCode, detail: &str) -> Response {
    let title = match status {
        StatusCode::NOT_FOUND => "non trovata",
        StatusCode::CONFLICT => "esiste già",
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => "macro non valida",
        _ => "errore",
    };
    problem(status, title, detail)
}

fn deny(e: crate::auth::AuthError) -> Response {
    e.into()
}

async fn db<T: Send + 'static>(
    st: &AppState,
    f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, Response> {
    let store = st.store.clone();
    tokio::task::spawn_blocking(move || f(&store.lock().expect("archivio avvelenato")))
        .await
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))
}

fn row_json(r: &MacroRow) -> Value {
    match serde_json::from_str::<Value>(&r.json) {
        Ok(m) => json!({"id": r.id, "enabled": r.enabled, "macro": m}),
        Err(e) => json!({"id": r.id, "enabled": r.enabled, "macro": null, "error": e.to_string()}),
    }
}

async fn load(st: &AppState, id: &str) -> Result<MacroRow, Response> {
    let key = id.to_owned();
    db(st, move |s| s.macro_row(&key))
        .await?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, &format!("macro `{id}` inesistente")))
}

async fn stored(st: &AppState, id: &str) -> Result<Macro, Response> {
    let row = load(st, id).await?;
    Macro::parse(&row.json).map_err(|e| {
        err(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("macro salvata non valida: {e}"),
        )
    })
}

/// Corpo → macro validata e `enabled` se dichiarato. Con `path_id` l'id può mancare dal corpo.
fn parse_body(body: &Bytes, path_id: Option<&str>) -> Result<(Macro, Option<bool>), Response> {
    let bad = |d: &str| err(StatusCode::BAD_REQUEST, d);
    let Ok(Value::Object(mut m)) = serde_json::from_slice::<Value>(body) else {
        return Err(bad("serve un oggetto JSON con la macro"));
    };
    let enabled = match m.remove("enabled") {
        None => None,
        Some(Value::Bool(b)) => Some(b),
        Some(_) => return Err(bad("enabled: booleano")),
    };
    if let Some(id) = path_id {
        match m.get("id") {
            None => {
                m.insert("id".into(), id.into());
            }
            Some(v) if v == id => {}
            Some(_) => return Err(bad("l'id del corpo non coincide con quello della rotta")),
        }
    }
    let m = Macro::parse(&Value::Object(Map::from_iter(m)).to_string()).map_err(|e| bad(&e))?;
    Ok((m, enabled))
}

pub async fn list(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match db(&st, Store::macros).await {
        Ok(rows) => {
            Json(json!({"items": rows.iter().map(row_json).collect::<Vec<_>>()})).into_response()
        }
        Err(r) => r,
    }
}

pub async fn get(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match load(&st, &id).await {
        Ok(r) => Json(row_json(&r)).into_response(),
        Err(r) => r,
    }
}

/// Le macro nascono spente; solo un admin le accende.
pub async fn create(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let (m, enabled) = match parse_body(&body, None) {
        Ok(x) => x,
        Err(r) => return r,
    };
    if enabled == Some(true) {
        if let Err(e) = p.require(Role::Admin) {
            return deny(e);
        }
    }
    let json = serde_json::to_string(&m).expect("macro serializzabile");
    let (id, on) = (m.id.clone(), enabled.unwrap_or(false));
    match db(&st, move |s| s.insert_macro_if_absent(&id, &json, on)).await {
        Ok(true) => match load(&st, &m.id).await {
            Ok(r) => (StatusCode::CREATED, Json(row_json(&r))).into_response(),
            Err(r) => r,
        },
        Ok(false) => err(StatusCode::CONFLICT, &format!("la macro `{}` esiste", m.id)),
        Err(r) => r,
    }
}

/// Un operator che cambia una macro la lascia spenta: ciò che le regole avviano lo ha riletto un admin.
pub async fn put(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let (m, enabled) = match parse_body(&body, Some(&id)) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let old = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    let admin = p.require(Role::Admin).is_ok();
    if enabled == Some(true) && !admin {
        return deny(crate::auth::AuthError::Forbidden(
            "role",
            "accendere una macro è da admin".into(),
        ));
    }
    let on = if admin {
        enabled.unwrap_or(old.enabled)
    } else {
        false
    };
    let json = serde_json::to_string(&m).expect("macro serializzabile");
    match db(&st, move |s| s.upsert_macro(&id, &json, on)).await {
        Ok(()) => match load(&st, &m.id).await {
            Ok(r) => Json(row_json(&r)).into_response(),
            Err(r) => r,
        },
        Err(r) => r,
    }
}

pub async fn delete(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    match db(&st, move |s| s.delete_macro(&id)).await {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => err(StatusCode::NOT_FOUND, "macro inesistente"),
        Err(r) => r,
    }
}

async fn set_enabled(p: Principal, st: AppState, id: String, on: bool) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return deny(e);
    }
    if let Err(r) = load(&st, &id).await {
        return r;
    }
    let key = id.clone();
    match db(&st, move |s| s.set_macro_enabled(&key, on)).await {
        Ok(_) => match load(&st, &id).await {
            Ok(r) => Json(row_json(&r)).into_response(),
            Err(r) => r,
        },
        Err(r) => r,
    }
}

pub async fn enable(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    set_enabled(p, st, id, true).await
}

pub async fn disable(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    set_enabled(p, st, id, false).await
}

fn plan_for(st: &AppState, m: &Macro, actor: &str, now: i64) -> Result<Plan, Refusal> {
    let settings = st
        .poller()
        .and_then(|p| p.snapshot(now).settings)
        .ok_or_else(|| {
            Refusal::new(
                "stale_settings",
                "impostazioni non ancora lette dal regolatore",
            )
        })?;
    let (asks, flow) = m.flow();
    let mut plan = make_plan(
        &asks,
        &Ctx {
            settings: &settings,
            limits: &st.control.limits(),
            actor,
            now,
        },
    )?;
    plan.flow = Some(flow);
    Ok(plan)
}

/// Cosa farebbe la macro adesso, senza agire e senza tenere il piano: passi, classe, avvisi e se ogni `expect`
/// varrebbe sulla lettura attuale.
pub async fn dry_run(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let m = match stored(&st, &id).await {
        Ok(m) => m,
        Err(r) => return r,
    };
    let now = unix_now();
    let plan = match plan_for(&st, &m, &p.actor(), now) {
        Ok(p) => p,
        Err(r) => return refuse(&r),
    };
    let tz = TimeZone::get(&st.tz).unwrap_or(TimeZone::UTC);
    let rt = st
        .poller()
        .map(|p| p.snapshot(now))
        .filter(|s| !s.stale)
        .and_then(|s| s.realtime);
    let expects: Vec<Value> = plan
        .flow
        .iter()
        .flat_map(|f| &f.items)
        .filter_map(|i| match i {
            Item::Expect { condition } => Some(
                json!({"condition": condition, "holds": condition.holds(rt.as_ref(), now, &tz)}),
            ),
            _ => None,
        })
        .collect();
    let mut body = plan_json(&plan);
    body["macro_id"] = json!(id);
    body["total_wait_s"] = json!(m.total_wait_s());
    body["expects"] = json!(expects);
    Json(body).into_response()
}

/// Avvio: il piano della macro, da applicare con `POST /actions/{plan}/apply`.
pub async fn plan(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let m = match stored(&st, &id).await {
        Ok(m) => m,
        Err(r) => return r,
    };
    let (asks, flow) = m.flow();
    create_flow(&st, &p, &asks, Some(flow), Role::Operator, unix_now())
}

/// `?limit=`: ultimi giri della macro, dal più recente.
pub async fn runs(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let limit = q
        .as_deref()
        .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("limit=")))
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(RUNS_DEFAULT)
        .clamp(1, RUNS_MAX);
    if let Err(r) = load(&st, &id).await {
        return r;
    }
    match db(&st, move |s| s.rule_runs(&run_key(&id), limit)).await {
        Ok(rows) => Json(json!({"items": rows.iter().map(|r| json!({
            "id": r.id, "ts": r.ts, "macro_id": r.rule_id.trim_start_matches("macro:"),
            "state": r.decision, "detail": r.detail, "action_ids": r.action_ids,
        })).collect::<Vec<_>>()}))
        .into_response(),
        Err(r) => r,
    }
}

/// Chiave dei giri di una macro in `rule_runs`.
pub fn run_key(id: &str) -> String {
    format!("macro:{id}")
}

/// Apply di un piano di macro: la macro corre in un compito suo e la risposta è `202`.
pub(super) fn spawn_run(
    st: &AppState,
    plan: Plan,
    bus: BusHandle,
    poller: Poller,
    guard: Option<RunGuard>,
) -> Response {
    let body = json!({
        "plan_id": plan.id,
        "macro_id": plan.flow.as_ref().map(|f| f.id.clone()),
        "state": "running",
        "steps": plan.steps.len(),
    });
    let st = st.clone();
    tokio::spawn(async move {
        let _guard = guard;
        finish(&st, &plan, &bus, &poller).await;
    });
    (StatusCode::ACCEPTED, Json(body)).into_response()
}

async fn finish(st: &AppState, plan: &Plan, bus: &BusHandle, poller: &Poller) {
    let Some(flow) = &plan.flow else { return };
    let tz = TimeZone::get(&st.tz).unwrap_or(TimeZone::UTC);
    let run = Runner {
        bus,
        store: &st.store,
        poller: Some(poller),
        origin: "api",
    };
    let realtime = || {
        Some(poller.snapshot(unix_now()))
            .filter(|s| !s.stale)
            .and_then(|s| s.realtime)
    };
    let notify = |priority: Priority, title: &str, body: &str| {
        let notice = Notice {
            key: format!("macro:{}:{}:{title}", flow.id, plan.id),
            priority,
            title: title.to_owned(),
            body: body.to_owned(),
        };
        let n = st.notifier.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(e) = n.send(&notice) {
                eprintln!("avviso della macro non registrato: {e}");
            }
        });
    };
    let env = FlowEnv {
        run: &run,
        realtime: &realtime,
        notify: &notify,
        tz: &tz,
    };
    let out = run_flow(plan, flow, &env, unix_now).await;
    timed::arm(&st.store, plan, &out.report, unix_now());
    publish(st, plan, &out.report);
    notify_plan(st, plan, &out.report);
    let row = RunRow {
        id: 0,
        ts: unix_now(),
        rule_id: run_key(&flow.id),
        decision: out.state.into(),
        detail: out
            .report
            .steps
            .iter()
            .map(|s| format!("{} {}: {}", s.key, s.state.as_str(), s.detail))
            .chain(out.notes.iter().cloned())
            .collect::<Vec<_>>()
            .join(" | "),
        action_ids: out.report.steps.iter().map(|s| s.action_id).collect(),
    };
    if let Err(e) = st
        .store
        .lock()
        .expect("archivio avvelenato")
        .insert_rule_run(&row)
    {
        eprintln!("giro della macro {} non salvato: {e}", flow.id);
    }
    st.events.publish(
        "rule",
        &json!({"macro_id": flow.id, "plan_id": plan.id, "state": out.state, "ts": unix_now()}),
    );
}

#[cfg(test)]
mod tests;
