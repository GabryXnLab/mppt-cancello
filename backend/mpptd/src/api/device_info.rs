//! `GET /device/info` (viewer) e `POST /device/info/refresh` (operator), be-80: il frame `B1` decodificato, letto a
//! richiesta con priorità interattiva e tenuto in cache in `Control`. Solo lettura (classe `safe`).
//! `B1` non porta versioni né numero di serie (la mappa è nel documento del protocollo): si espongono i campi noti
//! (`model_code`, indirizzo, velocità, impostazioni) e i byte non mappati in hex.

use std::time::Duration;

use ampinvt::decode::{b1_unmapped, decode_b1};
use ampinvt::frame::{ReadKind, Request, Response};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response as Http};
use axum::Json;
use serde_json::{json, Value};

use super::actions::problem_code;
use super::AppState;
use crate::auth::{Principal, Role};
use crate::link::bus::Priority;
use crate::poll::unix_now;

const READ_WAIT: Duration = Duration::from_secs(10);

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unavailable(detail: &str) -> Http {
    problem_code(
        StatusCode::SERVICE_UNAVAILABLE,
        "regolatore non raggiungibile",
        "link",
        detail,
    )
}

fn body(ts: i64, frame: &[u8], now: i64) -> Result<Value, String> {
    let full = decode_b1(frame).map_err(|e| format!("{e:?}"))?;
    let unmapped = b1_unmapped(frame).map_err(|e| format!("{e:?}"))?;
    let s = full.settings;
    Ok(json!({
        "age_s": now - ts,
        "read_at": ts,
        "model_code": s.model_code,
        "address": s.address,
        "baud_code": s.baud_code,
        "settings": serde_json::to_value(s).expect("impostazioni serializzabili"),
        "unmapped": unmapped.iter().map(|(o, b)| json!({"offset": o, "hex": format!("{b:02x}")})).collect::<Vec<_>>(),
        "frame": hex(frame),
    }))
}

/// Legge `B1` dal bus (classe `safe`) e lo mette in cache.
async fn read(st: &AppState) -> Result<(i64, Vec<u8>), Http> {
    let Some(bus) = st.link.bus() else {
        return Err(unavailable("nessun collegamento con l'Elfin"));
    };
    match bus
        .request(
            Request::Read(ReadKind::B1),
            Priority::Interactive,
            READ_WAIT,
        )
        .await
    {
        Ok(Response::Read(ReadKind::B1, f)) => {
            let entry = (unix_now(), f);
            *st.control.device_info.lock().expect("cache avvelenata") = Some(entry.clone());
            Ok(entry)
        }
        Ok(_) => Err(problem_code(
            StatusCode::BAD_GATEWAY,
            "risposta inattesa",
            "unexpected",
            "il regolatore non ha risposto con un frame B1",
        )),
        Err(e) => Err(unavailable(&format!("lettura di B1 fallita: {e:?}"))),
    }
}

async fn respond(st: &AppState, force: bool) -> Http {
    let cached = st
        .control
        .device_info
        .lock()
        .expect("cache avvelenata")
        .clone();
    let (ts, frame) = match cached {
        Some(c) if !force => c,
        _ => match read(st).await {
            Ok(c) => c,
            Err(r) => return r,
        },
    };
    match body(ts, &frame, unix_now()) {
        Ok(v) => Json(v).into_response(),
        Err(e) => problem_code(StatusCode::BAD_GATEWAY, "frame illeggibile", "decode", &e),
    }
}

pub async fn get(p: Principal, State(st): State<AppState>) -> Http {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    respond(&st, false).await
}

pub async fn refresh(p: Principal, State(st): State<AppState>) -> Http {
    if let Err(e) = p.require(Role::Operator) {
        return e.into();
    }
    respond(&st, true).await
}

#[cfg(test)]
mod tests;
