//! Script Rhai (ARCHITETTURA §8): CRUD `/scripts`, `enable|disable`, `dry-run`, `runs`, `POST /scripts/check`.
//! Come per le regole: abilitare e dare permessi (`Permissions` non vuoti) è da admin; un operator crea e modifica
//! script senza permessi, che nascono spenti e restano spenti dopo la sua modifica; un viewer legge e prova a secco.

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use jiff::tz::TimeZone;
use serde_json::{json, Map, Value};

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::auto::act::Env;
use crate::auto::rules::{Obs, Permissions};
use crate::auto::script::{self, Inputs, Script};
use crate::control::plan::Plan;
use crate::poll::unix_now;
use crate::store::{ScriptRow, Store, StoreError};

const RUNS_DEFAULT: u32 = 50;
const RUNS_MAX: u32 = 500;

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

fn row_json(r: &ScriptRow) -> Value {
    match serde_json::from_str::<Value>(&r.json) {
        Ok(s) => json!({"id": r.id, "enabled": r.enabled, "script": s}),
        Err(e) => json!({"id": r.id, "enabled": r.enabled, "script": null, "error": e.to_string()}),
    }
}

/// Corpo → script validato (sorgente compilato nella sandbox) e `enabled` se dichiarato.
fn parse_body(body: &Bytes, path_id: Option<&str>) -> Result<(Script, Option<bool>), Response> {
    let bad = |d: &str| err(StatusCode::BAD_REQUEST, d);
    let Ok(Value::Object(mut m)) = serde_json::from_slice::<Value>(body) else {
        return Err(bad("serve un oggetto JSON con lo script"));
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
    let s = Script::parse(&Value::Object(Map::from_iter(m)).to_string()).map_err(|e| bad(&e))?;
    Ok((s, enabled))
}

pub async fn list(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match db(&st, Store::scripts).await {
        Ok(rows) => {
            Json(json!({"items": rows.iter().map(row_json).collect::<Vec<_>>()})).into_response()
        }
        Err(r) => r,
    }
}

async fn load(st: &AppState, id: &str) -> Result<ScriptRow, Response> {
    let key = id.to_owned();
    db(st, move |s| s.script_row(&key))
        .await?
        .ok_or_else(|| err(StatusCode::NOT_FOUND, &format!("script `{id}` inesistente")))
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

fn no_permissions(s: &Script) -> bool {
    s.permissions == Permissions::default()
}

/// Un operator non dà permessi né accende.
fn operator_limits(p: &Principal, s: &Script, enabled: Option<bool>) -> Result<(), Response> {
    if p.require(Role::Admin).is_ok() {
        return Ok(());
    }
    let forbid = |d: &str| Err(deny(crate::auth::AuthError::Forbidden("role", d.into())));
    if !no_permissions(s) {
        return forbid("i permessi di uno script li dà solo un admin");
    }
    if enabled == Some(true) {
        return forbid("accendere uno script è da admin");
    }
    Ok(())
}

pub async fn create(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let (s, enabled) = match parse_body(&body, None) {
        Ok(x) => x,
        Err(r) => return r,
    };
    if let Err(r) = operator_limits(&p, &s, enabled) {
        return r;
    }
    let json = serde_json::to_string(&s).expect("script serializzabile");
    let (id, on) = (s.id.clone(), enabled.unwrap_or(false));
    match db(&st, move |x| x.insert_script_if_absent(&id, &json, on)).await {
        Ok(true) => match load(&st, &s.id).await {
            Ok(r) => (StatusCode::CREATED, Json(row_json(&r))).into_response(),
            Err(r) => r,
        },
        Ok(false) => err(
            StatusCode::CONFLICT,
            &format!("lo script `{}` esiste", s.id),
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
    let (s, enabled) = match parse_body(&body, Some(&id)) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let old = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    let admin = p.require(Role::Admin).is_ok();
    if let Err(r) = operator_limits(&p, &s, enabled) {
        return r;
    }
    // Chi non è admin non tocca uno script che ha già permessi.
    if !admin && !Script::parse(&old.json).is_ok_and(|o| no_permissions(&o)) {
        return deny(crate::auth::AuthError::Forbidden(
            "role",
            "uno script con permessi lo modifica solo un admin".into(),
        ));
    }
    let json = serde_json::to_string(&s).expect("script serializzabile");
    // Il sorgente cambiato da un operator non gira finché un admin non lo riaccende.
    let on = if admin {
        enabled.unwrap_or(old.enabled)
    } else {
        false
    };
    match db(&st, move |x| x.upsert_script(&id, &json, on)).await {
        Ok(()) => match load(&st, &s.id).await {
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
    if !Script::parse(&old.json).is_ok_and(|o| no_permissions(&o)) {
        if let Err(e) = p.require(Role::Admin) {
            return deny(e);
        }
    }
    match db(&st, move |x| x.delete_script(&id)).await {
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
    match db(&st, move |x| x.set_script_enabled(&key, on)).await {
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

/// `{"source": "…"}` oppure uno script intero: compila e valida senza salvare.
pub async fn check(p: Principal, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let Ok(Value::Object(m)) = serde_json::from_slice::<Value>(&body) else {
        return err(
            StatusCode::BAD_REQUEST,
            "serve un oggetto JSON con `source`",
        );
    };
    let r = if m.contains_key("id") {
        Script::parse(&Value::Object(m).to_string()).map(drop)
    } else {
        match m.get("source").and_then(Value::as_str) {
            Some(src) => script::check(src),
            None => return err(StatusCode::BAD_REQUEST, "source: testo obbligatorio"),
        }
    };
    match r {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(e) => Json(json!({"ok": false, "error": e})).into_response(),
    }
}

fn plan_json(p: &Plan) -> Value {
    json!({
        "id": p.id, "class": p.class, "warnings": p.warnings,
        "steps": p.steps.iter().map(|s| json!({"key": s.key, "before": s.before, "after": s.after})).collect::<Vec<_>>(),
    })
}

/// Lo script sullo stato attuale, senza agire: notifiche, piani, `apply` richiesto, log ed errore.
pub async fn dry_run(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    let row = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    let script = match Script::parse(&row.json) {
        Ok(s) => s,
        Err(e) => {
            return err(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("script salvato non valido: {e}"),
            )
        }
    };
    let tz = match TimeZone::get(&st.tz) {
        Ok(t) => t,
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("fuso {}: {e}", st.tz),
            )
        }
    };
    let now = unix_now();
    let snap = st.poller().map(|p| p.snapshot(now));
    let obs = Obs {
        realtime: snap.as_ref().filter(|s| !s.stale).and_then(|s| s.realtime),
        sample_ts: snap.as_ref().and_then(|s| s.age_s.map(|a| now - a)),
    };
    let inputs = {
        let env = Env {
            store: &st.store,
            bus: None,
            poller: None,
            notifier: None,
            settings: snap.as_ref().and_then(|s| s.settings.as_ref()),
            settings_age_s: snap.as_ref().and_then(|s| s.settings_age_s),
            identity_ok: st.link.identity_ok(),
            limits: &st.control.limits(),
            site: &st.control.site(),
            tz: &tz,
            gate: &st.control.gate,
        };
        Inputs::new(&script, &env, &obs, now)
    };
    let source = script.source;
    let o = match tokio::task::spawn_blocking(move || script::run(&source, inputs)).await {
        Ok(o) => o,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    Json(json!({
        "script_id": id, "at": now,
        "notices": o.notices.iter().map(|n| json!({"priority": n.priority, "title": n.title, "body": n.body})).collect::<Vec<_>>(),
        "plans": o.plans.iter().map(plan_json).collect::<Vec<_>>(),
        "apply": o.apply.as_ref().map(plan_json),
        "log": o.log, "error": o.error, "elapsed_ms": o.elapsed_ms,
    }))
    .into_response()
}

/// `?limit=`: ultimi giri dello script.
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
    let key = script::run_key(&id);
    match db(&st, move |s| s.rule_runs(&key, limit)).await {
        Ok(rows) => Json(json!({"items": rows.iter().map(|r| json!({
            "id": r.id, "ts": r.ts, "script_id": id, "decision": r.decision,
            "detail": r.detail, "action_ids": r.action_ids,
        })).collect::<Vec<_>>()}))
        .into_response(),
        Err(r) => r,
    }
}

#[cfg(test)]
mod tests;
