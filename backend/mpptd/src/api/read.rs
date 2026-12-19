//! Letture (ARCHITETTURA §5, gruppi stato e dispositivo): `/state`, `/link`, `/frames`, `/device/schema`,
//! `/settings`, `/settings/history`, `/timed`, `POST /settings/refresh`. Tutte chiedono `viewer`, il refresh `operator`.

use std::sync::atomic::Ordering;

use axum::extract::{RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::{link_name, problem, AppState};
use crate::auth::{Principal, Role};
use crate::link::bus::{Direction, FrameRecord, Outcome};
use crate::metrics;
use crate::poll::{unix_now, Snapshot};

const FRAMES_DEFAULT: usize = 200;
const FRAMES_MAX: usize = 2000;
const HISTORY_DEFAULT: u32 = 50;
const HISTORY_MAX: u32 = 500;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn settings_json(snap: &Snapshot) -> Value {
    match snap.settings {
        Some(s) => json!({
            "age_s": snap.settings_age_s,
            "values": serde_json::to_value(s).expect("impostazioni serializzabili"),
        }),
        None => Value::Null,
    }
}

/// Misure in unità SI; `ts` = istante della lettura.
pub(super) fn sample_json(snap: &Snapshot, now: i64) -> Value {
    let Some(r) = snap.realtime else {
        return Value::Null;
    };
    json!({
        "ts": snap.age_s.map(|a| now - a),
        "age_s": snap.age_s,
        "stale": snap.stale,
        "batt_v": f64::from(r.batt_cv) / 100.0,
        "pv_v": f64::from(r.pv_dv) / 10.0,
        "charge_a": f64::from(r.charge_ca) / 100.0,
        "temp_int_c": f64::from(r.temp_int_dc) / 10.0,
        "temp_batt_c": f64::from(r.temp_batt_dc) / 10.0,
        "today_wh": r.today_wh,
        "total_wh": r.total_wh,
        "alarms": r.alarms.0,
        "charge_bits": r.charge.0,
        "output_bits": r.outputs.0,
    })
}

pub async fn state(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let now = unix_now();
    let snap = st.poller().map(|p| p.snapshot(now));
    let settings = snap.as_ref().map_or(Value::Null, settings_json);
    Json(json!({
        "link": {"status": link_name(st.link.status()), "identity_ok": st.link.identity_ok()},
        "sample": snap.as_ref().map_or(Value::Null, |s| sample_json(s, now)),
        "derived": snap.as_ref().map_or(Value::Null, |s| json!({
            "power_w": s.power_w,
            "phase": s.phase.map(|f| f.as_str()),
            "day_energy_wh": s.day_energy_wh,
            "clock_drift_s": s.clock_drift_s,
        })),
        "settings": settings,
        "alerts": open_alerts(&st),
        "timed": armed_timed(&st),
        "last_error": snap.as_ref().and_then(|s| s.last_error.as_ref()).map(|e| format!("{e:?}")),
    }))
    .into_response()
}

/// Avvisi aperti (be-78): `alerts` di `/state`.
fn open_alerts(st: &AppState) -> Vec<Value> {
    st.store
        .lock()
        .ok()
        .and_then(|s| s.open_alerts().ok())
        .unwrap_or_default()
        .iter()
        .map(crate::notify::alert_json)
        .collect()
}

/// Azioni a tempo in corso (be-77): `timed[]` di `/state`.
fn armed_timed(st: &AppState) -> Vec<Value> {
    st.store
        .lock()
        .ok()
        .and_then(|s| s.armed_timed().ok())
        .unwrap_or_default()
        .iter()
        .map(crate::control::timed::to_json)
        .collect()
}

/// `GET /timed` (be-77): in corso e recenti, quelle in corso prima.
pub async fn timed(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let limit: u32 = qparam(&q, "limit")
        .unwrap_or(HISTORY_DEFAULT)
        .clamp(1, HISTORY_MAX);
    let rows = st
        .store
        .lock()
        .map_err(|_| "archivio avvelenato".to_string())
        .and_then(|s| s.timed_list(limit).map_err(|e| e.to_string()));
    match rows {
        Ok(rows) => Json(json!({
            "items": rows.iter().map(crate::control::timed::to_json).collect::<Vec<_>>()
        }))
        .into_response(),
        Err(e) => problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", &e),
    }
}

pub async fn link(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let bus = st.link.bus();
    let frames = metrics::frame_counts(&bus.as_ref().map(|b| b.frames()).unwrap_or_default());
    let by_outcome: serde_json::Map<String, Value> = frames
        .iter()
        .map(|(o, n)| (outcome_name(*o).to_string(), json!(n)))
        .collect();
    let (tx, rx) = bus.as_ref().map_or((0, 0), |b| {
        (
            b.bytes().tx.load(Ordering::Relaxed),
            b.bytes().rx.load(Ordering::Relaxed),
        )
    });
    Json(json!({
        "status": link_name(st.link.status()),
        "identity_ok": st.link.identity_ok(),
        "bytes": {"tx": tx, "rx": rx},
        "rejected": metrics::rejected(&st.link),
        "intruders": st.link.intruders.load(Ordering::Relaxed),
        // Conteggio sull'anello recente, non cumulativo.
        "frames": by_outcome,
    }))
    .into_response()
}

fn outcome_name(o: Outcome) -> &'static str {
    match o {
        Outcome::Ok => "ok",
        Outcome::Checksum => "checksum",
        Outcome::Timeout => "timeout",
        Outcome::Resync => "resync",
    }
}

/// Valore numerico del parametro `key` nella query (assente o non numerico: `None`).
fn qparam<T: std::str::FromStr>(raw: &Option<String>, key: &str) -> Option<T> {
    raw.as_deref()?
        .split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))?
        .parse()
        .ok()
}

fn frame_json(f: &FrameRecord) -> Value {
    json!({
        "unix_ms": f.unix_ms,
        "dir": match f.dir { Direction::Tx => "tx", Direction::Rx => "rx" },
        "hex": hex(&f.bytes),
        "outcome": outcome_name(f.outcome),
    })
}

/// Gli ultimi `limit` frame dell'anello in memoria, dal più vecchio.
pub async fn frames(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let limit: usize = qparam(&q, "limit")
        .unwrap_or(FRAMES_DEFAULT)
        .clamp(1, FRAMES_MAX);
    let since: Option<u64> = qparam(&q, "since");
    let all = st.link.bus().map(|b| b.frames()).unwrap_or_default();
    let sel: Vec<&FrameRecord> = all
        .iter()
        .filter(|f| since.is_none_or(|s| f.unix_ms > s))
        .collect();
    let skip = sel.len().saturating_sub(limit);
    let items: Vec<Value> = sel[skip..].iter().map(|f| frame_json(f)).collect();
    Json(json!({"frames": items})).into_response()
}

/// Registro con valori attuali e limiti effettivi.
pub async fn device_schema(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    // I limiti effettivi dipendono dal valore attuale (tipo di batteria, modalità): serve almeno un `B2`.
    let Some(settings) = st.poller().and_then(|p| p.snapshot(unix_now()).settings) else {
        return problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "impostazioni non lette",
            "il regolatore non ha ancora risposto a B2",
        );
    };
    Json(ampinvt::registry::schema_json(
        &settings,
        &st.control.limits(),
    ))
    .into_response()
}

pub async fn settings(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    match st.poller().map(|p| settings_json(&p.snapshot(unix_now()))) {
        Some(v) if !v.is_null() => Json(v).into_response(),
        _ => problem(
            StatusCode::NOT_FOUND,
            "nessuna lettura",
            "le impostazioni non sono ancora state lette",
        ),
    }
}

pub async fn settings_history(
    p: Principal,
    State(st): State<AppState>,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let limit: u32 = qparam(&q, "limit")
        .unwrap_or(HISTORY_DEFAULT)
        .clamp(1, HISTORY_MAX);
    let before: Option<i64> = qparam(&q, "before");
    let store = st.store.clone();
    let rows = tokio::task::spawn_blocking(move || {
        store
            .lock()
            .map_err(|_| "archivio avvelenato".to_string())?
            .settings_history(limit, before)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    match rows {
        Ok(rows) => {
            let next = (rows.len() as u32 == limit)
                .then(|| rows.last().map(|r| r.ts))
                .flatten();
            let items: Vec<Value> = rows
                .into_iter()
                .map(|r| {
                    let decoded =
                        serde_json::from_str(&r.decoded).unwrap_or(Value::String(r.decoded));
                    json!({"ts": r.ts, "source": r.source, "decoded": decoded})
                })
                .collect();
            Json(json!({"items": items, "next_before": next})).into_response()
        }
        Err(e) => problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", &e),
    }
}

/// Accoda una lettura `B2` (classe `safe`) e risponde subito 202: la lettura parte al prossimo ciclo del poller
/// (entro pochi secondi) e il risultato si legge da `/settings`.
pub async fn settings_refresh(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return e.into();
    }
    match st.poller() {
        Some(poller) => {
            poller.request_settings();
            (StatusCode::ACCEPTED, Json(json!({"requested": true}))).into_response()
        }
        None => problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "regolatore non collegato",
            "nessun collegamento con l'Elfin",
        ),
    }
}
