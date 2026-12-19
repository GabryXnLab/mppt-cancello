//! `POST /link/identity/confirm` (be-83, ARCHITETTURA §2): dopo un evento `link.identity` comandi e automazioni restano
//! sospesi finché un admin, con accesso recente, non conferma il dispositivo. La conferma va nel registro `actions`.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::poll::unix_now;
use crate::store::ActionRow;

pub async fn confirm_identity(p: Principal, State(st): State<AppState>) -> Response {
    let now = unix_now();
    if let Err(e) = p.require_recent(Role::Admin, now, false) {
        return e.into();
    }
    if st.link.identity_ok() {
        return Json(json!({"identity_ok": true, "action_id": null})).into_response();
    }
    let row = ActionRow {
        id: 0,
        ts: now,
        plan_id: format!("identity-{now}"),
        step: 0,
        actor: p.actor(),
        origin: "api".into(),
        kind: "identity".into(),
        key: "identity_confirm".into(),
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
        detail: "dispositivo confermato da un admin: comandi e automazioni riprendono".into(),
    };
    let id = match st.store.lock() {
        Ok(s) => s.insert_action(&row),
        Err(_) => {
            return problem(
                StatusCode::INTERNAL_SERVER_ERROR,
                "errore interno",
                "archivio avvelenato",
            )
        }
    };
    match id {
        Ok(id) => {
            st.link.confirm_identity();
            Json(json!({"identity_ok": true, "action_id": id})).into_response()
        }
        Err(e) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            &e.to_string(),
        ),
    }
}

#[cfg(test)]
mod tests;
