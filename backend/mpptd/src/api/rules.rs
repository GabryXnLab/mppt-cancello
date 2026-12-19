//! Regole e pausa delle automazioni (ARCHITETTURA §5 e §8): CRUD `/rules`, `enable|disable`, `dry-run`, `replay`,
//! `runs`, `/automation`. Abilitare e dare permessi (`Permissions` non vuoti) o azioni diverse da `notify` è da admin;
//! un operator crea e modifica regole di sola notifica (create spente); un viewer legge. Il motore rilegge le regole
//! accese a ogni minuto: una modifica vale al più dopo un minuto.

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use jiff::tz::TimeZone;
use serde_json::{json, Map, Value};

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::auto::act::{PAUSED_UNTIL, PAUSE_FOREVER};
use crate::auto::preview;
use crate::auto::rules::{Obs, Permissions, Rule, RuleAction};
use crate::poll::unix_now;
use crate::store::{ActionRow, RuleRow, Store, StoreError};

const RUNS_DEFAULT: u32 = 50;
const RUNS_MAX: u32 = 500;
const REPLAY_MAX_S: i64 = 31 * 86_400;
const PAUSE_DEFAULT_S: i64 = 3_600;
const PAUSE_MAX_S: i64 = 7 * 86_400;

fn err(status: StatusCode, detail: &str) -> Response {
    let title = match status {
        StatusCode::NOT_FOUND => "non trovato",
        StatusCode::CONFLICT => "esiste già",
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => "richiesta non valida",
        _ => "errore",
    };
    problem(status, title, detail)
}

fn deny(e: crate::auth::AuthError) -> Response {
    e.into()
}

/// Esegue `f` sull'archivio fuori dal runtime.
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

fn notify_only(r: &Rule) -> bool {
    r.permissions == Permissions::default()
        && r.actions
            .iter()
            .all(|a| matches!(a, RuleAction::Notify { .. }))
}

fn row_json(r: &RuleRow) -> Value {
    match serde_json::from_str::<Value>(&r.json) {
        Ok(rule) => json!({"id": r.id, "enabled": r.enabled, "rule": rule}),
        Err(e) => json!({"id": r.id, "enabled": r.enabled, "rule": null, "error": e.to_string()}),
    }
}

/// Corpo → regola validata e `enabled` se dichiarato. Con `path_id` l'id può mancare dal corpo.
fn parse_body(body: &Bytes, path_id: Option<&str>) -> Result<(Rule, Option<bool>), Response> {
    let bad = |d: &str| err(StatusCode::BAD_REQUEST, d);
    let Ok(Value::Object(mut m)) = serde_json::from_slice::<Value>(body) else {
        return Err(bad("serve un oggetto JSON con la regola"));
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
    let rule = Rule::parse(&Value::Object(Map::from_iter(m)).to_string()).map_err(|e| bad(&e))?;
    Ok((rule, enabled))
}

pub async fn list(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match db(&st, Store::rules).await {
        Ok(rows) => {
            Json(json!({"items": rows.iter().map(row_json).collect::<Vec<_>>()})).into_response()
        }
        Err(r) => r,
    }
}

async fn load(st: &AppState, id: &str) -> Result<RuleRow, Response> {
    let key = id.to_owned();
    db(st, move |s| s.rule(&key))
        .await?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, &format!("regola `{id}` inesistente")))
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

/// Un operator non porta fuori dalla sola notifica né accende.
fn operator_limits(p: &Principal, rule: &Rule, enabled: Option<bool>) -> Result<(), Response> {
    if p.require(Role::Admin).is_ok() {
        return Ok(());
    }
    let forbid = |d: &str| Err(deny(crate::auth::AuthError::Forbidden("role", d.into())));
    if !notify_only(rule) {
        return forbid("permessi e azioni oltre `notify` li dà solo un admin");
    }
    if enabled == Some(true) {
        return forbid("accendere una regola è da admin");
    }
    Ok(())
}

pub async fn create(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let (rule, enabled) = match parse_body(&body, None) {
        Ok(x) => x,
        Err(r) => return r,
    };
    if let Err(r) = operator_limits(&p, &rule, enabled) {
        return r;
    }
    let json = serde_json::to_string(&rule).expect("regola serializzabile");
    let (id, on) = (rule.id.clone(), enabled.unwrap_or(false));
    match db(&st, move |s| s.insert_rule_if_absent(&id, &json, on)).await {
        Ok(true) => match load(&st, &rule.id).await {
            Ok(r) => (StatusCode::CREATED, Json(row_json(&r))).into_response(),
            Err(r) => r,
        },
        Ok(false) => err(
            StatusCode::CONFLICT,
            &format!("la regola `{}` esiste", rule.id),
        ),
        Err(r) => r,
    }
}

pub async fn put(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let (rule, enabled) = match parse_body(&body, Some(&id)) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let old = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    // Chi non è admin non tocca nemmeno una regola che oggi fa di più della notifica.
    if let Err(r) = operator_limits(&p, &rule, enabled) {
        return r;
    }
    if p.require(Role::Admin).is_err() && !Rule::parse(&old.json).is_ok_and(|o| notify_only(&o)) {
        return operator_limits(
            &p,
            &Rule {
                actions: vec![RuleAction::Pause { duration_s: 1 }],
                ..rule
            },
            None,
        )
        .err()
        .unwrap_or_else(|| err(StatusCode::FORBIDDEN, "regola oltre la sola notifica"));
    }
    let json = serde_json::to_string(&rule).expect("regola serializzabile");
    let on = enabled.unwrap_or(old.enabled);
    match db(&st, move |s| s.upsert_rule(&id, &json, on)).await {
        Ok(()) => match load(&st, &rule.id).await {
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
    let old = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    if !Rule::parse(&old.json).is_ok_and(|o| notify_only(&o)) {
        if let Err(e) = p.require(Role::Admin) {
            return deny(e);
        }
    }
    match db(&st, move |s| s.delete_rule(&id)).await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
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
    match db(&st, move |s| s.set_rule_enabled(&key, on)).await {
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

async fn stored_rule(st: &AppState, id: &str) -> Result<Rule, Response> {
    let row = load(st, id).await?;
    Rule::parse(&row.json).map_err(|e| {
        err(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("regola salvata non valida: {e}"),
        )
    })
}

fn tz(st: &AppState) -> Result<TimeZone, Response> {
    TimeZone::get(&st.tz).map_err(|e| {
        err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("fuso {}: {e}", st.tz),
        )
    })
}

/// La regola sullo stato attuale, senza agire.
pub async fn dry_run(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let (rule, tz) = match (stored_rule(&st, &id).await, tz(&st)) {
        (Ok(r), Ok(t)) => (r, t),
        (Err(r), _) | (_, Err(r)) => return r,
    };
    let now = unix_now();
    let snap = st.poller().map(|p| p.snapshot(now));
    let obs = Obs {
        realtime: snap.as_ref().filter(|s| !s.stale).and_then(|s| s.realtime),
        sample_ts: snap.as_ref().and_then(|s| s.age_s.map(|a| now - a)),
    };
    let r = preview::dry_run(&rule, &obs, now, &tz);
    Json(json!({"rule_id": id, "at": now, "decision": r.decision, "conditions_hold": r.conditions_hold, "note": r.note}))
        .into_response()
}

fn qparam<'a>(raw: &'a Option<String>, key: &str) -> Option<&'a str> {
    raw.as_deref()?
        .split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))
}

/// `?from&to` (secondi unix, default le ultime 24 h) sullo storico dei campioni.
pub async fn replay(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let now = unix_now();
    let num = |k: &str, d: i64| match qparam(&q, k) {
        None | Some("") => Ok(d),
        Some(v) => v
            .parse::<i64>()
            .map_err(|_| err(StatusCode::BAD_REQUEST, &format!("{k}: secondi unix"))),
    };
    let (from, to) = match (num("to", now), num("from", now - 86_400)) {
        (Ok(t), Ok(f)) => (f, t),
        (Err(r), _) | (_, Err(r)) => return r,
    };
    if from >= to || to - from > REPLAY_MAX_S {
        return err(
            StatusCode::BAD_REQUEST,
            "intervallo: from < to, al più 31 giorni",
        );
    }
    let (rule, tz) = match (stored_rule(&st, &id).await, tz(&st)) {
        (Ok(r), Ok(t)) => (r, t),
        (Err(r), _) | (_, Err(r)) => return r,
    };
    let samples = match db(&st, move |s| s.samples_between(from, to)).await {
        Ok(v) => v,
        Err(r) => return r,
    };
    match preview::replay(&rule, &samples, to, &tz) {
        Ok(hits) => {
            let fired = hits.iter().filter(|h| h.decision == "fire").count();
            Json(json!({"rule_id": id, "from": from, "to": to, "samples": samples.len(), "fired": fired, "hits": hits}))
                .into_response()
        }
        Err(e) => err(StatusCode::UNPROCESSABLE_ENTITY, &e),
    }
}

/// `?limit=`: ultimi giri (scatti, rientri, trattenuti) della regola.
pub async fn runs(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let limit = qparam(&q, "limit")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(RUNS_DEFAULT)
        .clamp(1, RUNS_MAX);
    if let Err(r) = load(&st, &id).await {
        return r;
    }
    match db(&st, move |s| s.rule_runs(&id, limit)).await {
        Ok(rows) => Json(json!({"items": rows.iter().map(|r| json!({
            "id": r.id, "ts": r.ts, "rule_id": r.rule_id, "decision": r.decision,
            "detail": r.detail, "action_ids": r.action_ids,
        })).collect::<Vec<_>>()}))
        .into_response(),
        Err(r) => r,
    }
}

async fn paused_until(st: &AppState) -> Result<Option<i64>, Response> {
    let v = db(st, |s| s.kv_get(PAUSED_UNTIL)).await?;
    Ok(v.and_then(|v| v.parse::<i64>().ok())
        .filter(|u| *u > unix_now()))
}

fn paused_json(until: Option<i64>) -> Response {
    let forever = until == Some(PAUSE_FOREVER);
    // Pausa senza scadenza: `paused` true e `paused_until` null.
    let until = until.filter(|u| *u != PAUSE_FOREVER);
    Json(json!({"paused": until.is_some() || forever, "paused_until": until})).into_response()
}

pub async fn automation(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match paused_until(&st).await {
        Ok(u) => paused_json(u),
        Err(r) => r,
    }
}

/// `{"duration_s":N}` (default 1 h, al più 7 giorni; operator) oppure `{"duration_s":null}` = senza scadenza
/// (admin con accesso recente, registrata in `actions`; un avviso ogni 24 h in `auto::pause`).
pub async fn pause(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    let now = unix_now();
    // `None` = senza scadenza.
    let secs = if body.is_empty() {
        Some(PAUSE_DEFAULT_S)
    } else {
        match serde_json::from_slice::<Value>(&body)
            .ok()
            .and_then(|v| v.get("duration_s").cloned())
        {
            Some(Value::Null) => None,
            Some(d) => match d.as_i64() {
                Some(s) if (1..=PAUSE_MAX_S).contains(&s) => Some(s),
                _ => {
                    return err(
                        StatusCode::BAD_REQUEST,
                        "duration_s: 1..604800 secondi o null",
                    )
                }
            },
            None => {
                return err(
                    StatusCode::BAD_REQUEST,
                    "duration_s: 1..604800 secondi o null",
                )
            }
        }
    };
    let checked = match secs {
        Some(_) => p.require(Role::Operator),
        None => p.require_recent(Role::Admin, now, false),
    };
    if let Err(e) = checked {
        return deny(e);
    }
    let Some(secs) = secs else {
        return pause_forever(&p, &st, now).await;
    };
    let until = now + secs;
    match db(&st, move |s| s.kv_set(PAUSED_UNTIL, &until.to_string())).await {
        Ok(()) => paused_json(Some(until)),
        Err(r) => r,
    }
}

/// Pausa senza scadenza: kv e riga del registro `actions` (come la conferma d'identità di `link.rs`).
async fn pause_forever(p: &Principal, st: &AppState, now: i64) -> Response {
    let row = ActionRow {
        id: 0,
        ts: now,
        plan_id: format!("pause-{now}"),
        step: 0,
        actor: p.actor(),
        origin: "api".into(),
        kind: "automation_pause".into(),
        key: "automation_pause".into(),
        class: "danger".into(),
        cmd: 0,
        code: 0,
        tx_hex: String::new(),
        rx_hex: None,
        before: None,
        after: None,
        observed: None,
        duration_s: None,
        state: "applied".into(),
        detail: "automazioni in pausa senza scadenza".into(),
    };
    let r = db(st, move |s| {
        s.kv_set(PAUSED_UNTIL, &PAUSE_FOREVER.to_string())?;
        // Il primo avviso parte al giro successivo, poi uno ogni 24 h.
        s.kv_set(crate::auto::pause::REMINDED, "0")?;
        s.insert_action(&row).map(|_| ())
    })
    .await;
    match r {
        Ok(()) => paused_json(Some(PAUSE_FOREVER)),
        Err(r) => r,
    }
}

pub async fn resume(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    match db(&st, |s| s.kv_set(PAUSED_UNTIL, "0")).await {
        Ok(()) => paused_json(None),
        Err(r) => r,
    }
}

#[cfg(test)]
mod tests;
