//! Profili (ARCHITETTURA §5): `GET /profiles`, `GET|PUT|DELETE /profiles/{id}`, `POST /profiles/{id}/plan`.
//! Lettura da viewer; creare, cambiare e cancellare da operator; il piano segue le classi delle scritture coinvolte
//! (lo decide `actions::create`). `baseline` non si cambia né si cancella.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::actions::{class_str, create, problem_code, refuse};
use super::AppState;
use crate::auth::{Principal, Role};
use crate::control::profile::{self, Values, BASELINE};
use crate::control::Refusal;
use crate::poll::unix_now;
use crate::store::{ProfileRow, Store, StoreError};

fn deny(e: crate::auth::AuthError) -> Response {
    e.into()
}

fn fail(status: StatusCode, code: &str, detail: &str) -> Response {
    problem_code(status, "profilo non valido", code, detail)
}

async fn db<T: Send + 'static>(
    st: &AppState,
    f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, Response> {
    let store = st.store.clone();
    tokio::task::spawn_blocking(move || f(&store.lock().expect("archivio avvelenato")))
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, "store", &e.to_string()))?
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, "store", &e.to_string()))
}

fn values_of(r: &ProfileRow) -> Values {
    serde_json::from_str(&r.values_json).unwrap_or_default()
}

/// Il profilo, con la differenza rispetto alle impostazioni lette (`diff` assente se non sono ancora arrivate).
fn row_json(st: &AppState, r: &ProfileRow) -> Value {
    let values = values_of(r);
    let settings = st.poller().and_then(|p| p.snapshot(unix_now()).settings);
    let diff = settings.map(|s| {
        profile::diff(&values, &s)
            .iter()
            .map(|c| json!({"key": c.key, "current": c.current, "profile": c.target, "class": class_str(c.class)}))
            .collect::<Vec<_>>()
    });
    json!({
        "id": r.id, "name": r.name, "values": values, "builtin": r.id == BASELINE,
        "updated_at": r.updated_at, "updated_by": r.updated_by, "diff": diff,
    })
}

async fn load(st: &AppState, id: &str) -> Result<ProfileRow, Response> {
    let key = id.to_owned();
    db(st, move |s| s.profile(&key)).await?.ok_or_else(|| {
        problem_code(
            StatusCode::NOT_FOUND,
            "non trovato",
            "unknown_profile",
            &format!("profilo `{id}` inesistente"),
        )
    })
}

pub async fn list(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match db(&st, Store::profiles).await {
        Ok(rows) => {
            Json(json!({"items": rows.iter().map(|r| row_json(&st, r)).collect::<Vec<_>>()}))
                .into_response()
        }
        Err(r) => r,
    }
}

pub async fn get(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return deny(e);
    }
    match load(&st, &id).await {
        Ok(r) => Json(row_json(&st, &r)).into_response(),
        Err(r) => r,
    }
}

fn baseline_locked() -> Response {
    fail(
        StatusCode::CONFLICT,
        "baseline",
        "`baseline` è la lettura del 2026-12-08: non si cambia né si cancella",
    )
}

/// `{"name":"Inverno","values":{"float_voltage":1370}}`: crea o sostituisce il profilo.
pub async fn put(
    p: Principal,
    State(st): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct B {
        name: String,
        values: Values,
    }
    let bad = |d: &str| fail(StatusCode::BAD_REQUEST, "bad_request", d);
    if !profile::valid_id(&id) {
        return bad("id: da 1 a 40 caratteri fra minuscole, cifre e trattini");
    }
    if id == BASELINE {
        return baseline_locked();
    }
    let Ok(b) = serde_json::from_slice::<B>(&body) else {
        return bad("serve {\"name\":\"…\",\"values\":{\"chiave\":intero}}");
    };
    if b.name.trim().is_empty() || b.name.len() > 80 {
        return bad("name: da 1 a 80 caratteri");
    }
    if let Err(e) = profile::validate(&b.values) {
        return fail(StatusCode::UNPROCESSABLE_ENTITY, "values", &e);
    }
    let row = ProfileRow {
        id: id.clone(),
        name: b.name.trim().to_owned(),
        values_json: serde_json::to_string(&b.values).expect("valori serializzabili"),
        updated_at: unix_now(),
        updated_by: p.actor(),
    };
    let existed = match db(&st, {
        let (id, row) = (id.clone(), row.clone());
        move |s| {
            let existed = s.profile(&id)?.is_some();
            s.upsert_profile(&row)?;
            Ok(existed)
        }
    })
    .await
    {
        Ok(e) => e,
        Err(r) => return r,
    };
    let status = if existed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    (status, Json(row_json(&st, &row))).into_response()
}

pub async fn delete(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    if id == BASELINE {
        return baseline_locked();
    }
    match db(&st, move |s| s.delete_profile(&id)).await {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => fail(
            StatusCode::NOT_FOUND,
            "unknown_profile",
            "profilo inesistente",
        ),
        Err(r) => r,
    }
}

/// Piano che porta le impostazioni al profilo: solo i valori diversi, nell'ordine in cui ciascuno è valido.
/// Si applica con `POST /actions/{plan}/apply`, con le conferme della classe più alta dei passi.
pub async fn plan(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return deny(e);
    }
    let row = match load(&st, &id).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    let now = unix_now();
    let Some(settings) = st.poller().and_then(|p| p.snapshot(now).settings) else {
        return refuse(&Refusal::new(
            "stale_settings",
            "impostazioni non ancora lette dal regolatore",
        ));
    };
    match profile::asks(&values_of(&row), &settings, &st.control.limits()) {
        Ok(asks) => create(&st, &p, &asks, Role::Operator, now),
        Err(r) => refuse(&r),
    }
}

#[cfg(test)]
mod tests;
