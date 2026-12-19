//! `GET/PUT /notify/channels` (admin, be-79): per canale acceso/spento, priorità minima e attesa minima fra due
//! invii. Le preferenze stanno nel `kv` (`notify::prefs`); i segreti non escono mai: solo `configured`.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::notify::prefs::CHANNELS;
use crate::notify::{ChannelPrefs, Prefs, Priority};

/// Un massimo di un giorno: oltre, il canale sarebbe di fatto muto.
const GAP_MAX_S: i64 = 86_400;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PutBody {
    channels: Vec<ChannelPatch>,
}

/// Solo i campi presenti cambiano.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChannelPatch {
    channel: String,
    enabled: Option<bool>,
    min_priority: Option<Priority>,
    min_gap_s: Option<i64>,
}

fn view(st: &AppState, prefs: &Prefs) -> Response {
    let configured = st.notifier.channels();
    let items: Vec<_> = CHANNELS
        .iter()
        .map(|c| {
            let p = prefs.get(c);
            json!({"channel": c, "configured": configured.contains(c), "enabled": p.enabled,
                "min_priority": p.min_priority.as_str(), "min_gap_s": p.min_gap_s})
        })
        .collect();
    Json(json!({"channels": items})).into_response()
}

fn internal(e: &str) -> Response {
    problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", e)
}

pub async fn get(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    match st.notifier.prefs() {
        Ok(prefs) => view(&st, &prefs),
        Err(e) => internal(&e),
    }
}

pub async fn put(p: Principal, State(st): State<AppState>, body: Bytes) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    let bad = |d: &str| problem(StatusCode::BAD_REQUEST, "richiesta non valida", d);
    let Ok(b) = serde_json::from_slice::<PutBody>(&body) else {
        return bad("serve {\"channels\":[{\"channel\":\"ntfy\",\"enabled\":true,\"min_priority\":\"low|default|high|urgent\",\"min_gap_s\":0}]}");
    };
    let mut prefs = match st.notifier.prefs() {
        Ok(p) => p,
        Err(e) => return internal(&e),
    };
    for c in b.channels {
        let Some(name) = CHANNELS.iter().find(|n| **n == c.channel) else {
            return bad(&format!("canale `{}` sconosciuto", c.channel));
        };
        let mut cur: ChannelPrefs = prefs.get(name);
        cur.enabled = c.enabled.unwrap_or(cur.enabled);
        cur.min_priority = c.min_priority.unwrap_or(cur.min_priority);
        if let Some(g) = c.min_gap_s {
            if !(0..=GAP_MAX_S).contains(&g) {
                return bad(&format!("min_gap_s fra 0 e {GAP_MAX_S}"));
            }
            cur.min_gap_s = g;
        }
        prefs.0.insert((*name).to_owned(), cur);
    }
    match st.notifier.set_prefs(&prefs) {
        Ok(()) => view(&st, &prefs),
        Err(e) => internal(&e),
    }
}

#[cfg(test)]
mod tests;
