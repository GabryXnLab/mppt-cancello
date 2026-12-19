//! `/me`, `/members`, `/tokens` (ARCHITETTURA §5, gruppo accessi). Membri e token li gestisce solo un admin.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::{problem, AppState};
use crate::auth::{new_token, Identity, Principal, Role};
use crate::poll::unix_now;
use crate::store::{Member, StoreError, TokenInfo};

/// Durata massima di un token macchina.
const MAX_TOKEN_DAYS: i64 = 366;

fn internal(e: StoreError) -> Response {
    problem(
        StatusCode::INTERNAL_SERVER_ERROR,
        "errore interno",
        &e.to_string(),
    )
}

fn bad(detail: &str) -> Response {
    problem(StatusCode::BAD_REQUEST, "richiesta non valida", detail)
}

fn body_object(body: &[u8]) -> Result<serde_json::Map<String, Value>, Response> {
    match serde_json::from_slice(body) {
        Ok(Value::Object(m)) => Ok(m),
        _ => Err(bad("serve un oggetto JSON")),
    }
}

fn store_do<T>(
    st: &AppState,
    f: impl FnOnce(&crate::store::Store) -> Result<T, StoreError>,
) -> Result<T, Response> {
    let s = st.store.lock().map_err(|_| {
        problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            "archivio avvelenato",
        )
    })?;
    f(&s).map_err(internal)
}

pub async fn me(p: Principal) -> Response {
    let role = p.role.map(Role::as_str);
    let body = match &p.identity {
        Identity::User { sub, iat, aal, .. } => {
            json!({"kind": "user", "sub": sub, "role": role, "iat": iat, "aal": aal})
        }
        Identity::Token { id, name } => {
            json!({"kind": "token", "id": id, "name": name, "role": role})
        }
    };
    Json(body).into_response()
}

fn token_json(t: &TokenInfo) -> Value {
    json!({"id": t.id, "name": t.name, "role": t.role, "created_by": t.created_by,
        "created_at": t.created_at, "expires_at": t.expires_at, "last_used": t.last_used})
}

pub async fn members(State(st): State<AppState>, p: Principal) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    match store_do(&st, |s| s.members()) {
        Ok(ms) => {
            let list: Vec<Value> = ms
                .iter()
                .map(|m| {
                    json!({"sub": m.sub, "role": m.role, "label": m.label,
                        "added_by": m.added_by, "added_at": m.added_at})
                })
                .collect();
            Json(json!({"members": list})).into_response()
        }
        Err(r) => r,
    }
}

/// `{"sub", "role": "viewer|operator|admin" | null, "label"?}`; `role: null` toglie il membro.
pub async fn put_member(State(st): State<AppState>, p: Principal, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    let b = match body_object(&body) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(sub) = b
        .get("sub")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return bad("manca sub");
    };
    if st.auth.is_config_admin(sub) {
        return problem(
            StatusCode::CONFLICT,
            "admin di configurazione",
            "il sub della configurazione è sempre admin e non si cambia da qui",
        );
    }
    let role = match b.get("role") {
        Some(Value::Null) => None,
        Some(Value::String(r)) => match Role::parse(r) {
            Some(r) => Some(r),
            None => return bad("role: viewer, operator, admin o null"),
        },
        _ => return bad("manca role (null per togliere)"),
    };
    let label = b.get("label").and_then(Value::as_str).map(str::to_owned);
    let res = match role {
        None => store_do(&st, |s| s.member_remove(sub)).map(|had| {
            if had {
                StatusCode::NO_CONTENT.into_response()
            } else {
                problem(StatusCode::NOT_FOUND, "non trovato", "membro inesistente")
            }
        }),
        Some(r) => {
            let m = Member {
                sub: sub.to_owned(),
                role: r.as_str().to_owned(),
                label,
                added_by: p.actor(),
                added_at: unix_now(),
            };
            store_do(&st, |s| s.member_put(&m)).map(|()| {
                Json(json!({"sub": m.sub, "role": m.role, "label": m.label})).into_response()
            })
        }
    };
    res.unwrap_or_else(|r| r)
}

pub async fn tokens(State(st): State<AppState>, p: Principal) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    match store_do(&st, |s| s.tokens()) {
        Ok(ts) => {
            Json(json!({"tokens": ts.iter().map(token_json).collect::<Vec<_>>()})).into_response()
        }
        Err(r) => r,
    }
}

/// `{"name", "role": "viewer|operator", "ttl_days"?}` → 201 col token in chiaro, mostrato solo qui.
pub async fn create_token(State(st): State<AppState>, p: Principal, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    let b = match body_object(&body) {
        Ok(b) => b,
        Err(r) => return r,
    };
    let Some(name) = b
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return bad("manca name");
    };
    let Some(role) = b
        .get("role")
        .and_then(Value::as_str)
        .and_then(Role::parse)
        .filter(|r| r.allowed_for_token())
    else {
        return bad("role: viewer o operator (un token non è mai admin)");
    };
    let days = match b.get("ttl_days") {
        None | Some(Value::Null) => MAX_TOKEN_DAYS,
        Some(v) => match v.as_i64().filter(|d| (1..=MAX_TOKEN_DAYS).contains(d)) {
            Some(d) => d,
            None => return bad("ttl_days: da 1 a 366"),
        },
    };
    let now = unix_now();
    let expires = now + days * 86_400;
    let (token, hash) = new_token();
    match store_do(&st, |s| s.token_insert(name, role.as_str(), &hash, &p.actor(), now, Some(expires))) {
        Ok(id) => (
            StatusCode::CREATED,
            Json(json!({"id": id, "name": name, "role": role.as_str(), "expires_at": expires, "token": token})),
        )
            .into_response(),
        Err(r) => r,
    }
}

pub async fn delete_token(
    State(st): State<AppState>,
    p: Principal,
    Path(id): Path<String>,
) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    let Ok(id) = id.parse::<i64>() else {
        return bad("id del token: un intero");
    };
    match store_do(&st, |s| s.token_remove(id)) {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => problem(StatusCode::NOT_FOUND, "non trovato", "token inesistente"),
        Err(r) => r,
    }
}
