//! `GET /stream?topics=…&live=1` (ARCHITETTURA §5): SSE con `id` crescente, ripresa con `Last-Event-ID` dall'anello
//! di `events::RING` eventi e `heartbeat` (senza `id`, non sposta la ripresa). Chiede `viewer`.
//! `live=1`: finché la connessione è aperta pinga il poller, che resta live per `live_tail` dopo l'ultimo ping.

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::extract::{RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use futures_core::Stream;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};

use super::{link_name, problem, read, AppState};
use crate::auth::{Principal, Role};
use crate::events::{Hub, TOPICS};
use crate::link::state::{Link, LinkEvent};
use crate::poll::{unix_now, Poller};

#[derive(Clone, Copy)]
pub struct Timing {
    pub heartbeat: Duration,
    /// Intervallo fra due ping al poller con `live=1`: ben sotto `live_tail` (60 s).
    pub live_ping: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            heartbeat: Duration::from_secs(15),
            live_ping: Duration::from_secs(10),
        }
    }
}

struct Rx(mpsc::Receiver<Result<Event, Infallible>>);

impl Stream for Rx {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.poll_recv(cx)
    }
}

fn bad(detail: &str) -> Response {
    problem(StatusCode::BAD_REQUEST, "richiesta non valida", detail)
}

fn param<'a>(raw: &'a str, key: &str) -> Option<&'a str> {
    raw.split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))
}

/// `topics` assente = tutti; un argomento sconosciuto è un errore (`Err` col nome).
fn parse_topics(raw: &str) -> Result<Vec<&'static str>, String> {
    let Some(list) = param(raw, "topics").filter(|l| !l.is_empty()) else {
        return Ok(TOPICS.to_vec());
    };
    list.replace("%2C", ",")
        .replace("%2c", ",")
        .split(',')
        .map(|t| {
            TOPICS
                .iter()
                .find(|k| **k == t)
                .copied()
                .ok_or_else(|| t.to_string())
        })
        .collect()
}

pub async fn stream(
    p: Principal,
    State(st): State<AppState>,
    headers: HeaderMap,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let q = q.unwrap_or_default();
    let topics = match parse_topics(&q) {
        Ok(t) => t,
        Err(t) => {
            let valid = TOPICS.join(", ");
            return bad(&format!("argomento `{t}` sconosciuto (validi: {valid})"));
        }
    };
    let live = param(&q, "live") == Some("1");
    let from = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        // Senza ripresa si parte dall'ultimo evento: niente passato.
        .unwrap_or_else(|| st.events.latest());
    let (tx, rx) = mpsc::channel(32);
    let events = st.events.clone();
    tokio::spawn(async move {
        let ping = move || {
            if let Some(p) = st.poller() {
                p.live_ping();
            }
        };
        pump(
            events,
            tx,
            topics,
            from,
            live.then_some(ping),
            Timing::default(),
        )
        .await;
    });
    Sse::new(Rx(rx)).into_response()
}

fn sse(e: &crate::events::Event) -> Event {
    Event::default()
        .id(e.id.to_string())
        .event(e.topic)
        .data(&e.data)
}

/// Invia gli eventi dopo `last` e poi quelli nuovi, finché il client non chiude.
pub(crate) async fn pump(
    hub: Hub,
    tx: mpsc::Sender<Result<Event, Infallible>>,
    topics: Vec<&'static str>,
    mut last: u64,
    ping: Option<impl Fn()>,
    timing: Timing,
) {
    let mut changed = hub.watch();
    let mut hb = tokio::time::interval(timing.heartbeat);
    let mut lp = tokio::time::interval(timing.live_ping);
    hb.tick().await;
    loop {
        let s = hub.since(last);
        if s.lost {
            let d = json!({"last_event_id": last, "latest": s.latest});
            if tx
                .send(Ok(Event::default().event("resync").data(d.to_string())))
                .await
                .is_err()
            {
                return;
            }
        }
        for e in &s.events {
            if topics.contains(&e.topic) && tx.send(Ok(sse(e))).await.is_err() {
                return;
            }
        }
        last = s.latest;
        tokio::select! {
            r = changed.changed() => if r.is_err() { return },
            _ = hb.tick() => {
                let d = json!({"ts": unix_now(), "latest": last});
                if tx.send(Ok(Event::default().event("heartbeat").data(d.to_string()))).await.is_err() {
                    return;
                }
            }
            _ = lp.tick(), if ping.is_some() => {
                if let Some(f) = &ping { f() }
            }
            () = tx.closed() => return,
        }
    }
}

/// Dati dell'evento `sample`: la lettura e le derivate come in `/state`.
fn sample_event(p: &Poller, now: i64) -> Value {
    let snap = p.snapshot(now);
    json!({
        "sample": read::sample_json(&snap, now),
        "derived": {
            "power_w": snap.power_w,
            "phase": snap.phase.map(|f| f.as_str()),
            "day_energy_wh": snap.day_energy_wh,
        },
    })
}

/// Un evento `sample` per ogni `B3` in cache del poller; finisce quando il poller viene lasciato.
pub async fn forward_samples(poller: Poller, hub: Hub) {
    let mut rx = poller.subscribe_samples();
    loop {
        match rx.recv().await {
            Ok(()) | Err(broadcast::error::RecvError::Lagged(_)) => {
                hub.publish("sample", &sample_event(&poller, unix_now()));
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

/// Eventi del collegamento: `link` (stato) e `settings` (cambiate fuori da noi).
pub async fn forward_link(link: Arc<Link>, hub: Hub) {
    let mut rx = link.subscribe();
    loop {
        let ev = match rx.recv().await {
            Ok(e) => e,
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => return,
        };
        let status = link_name(link.status());
        let (topic, data) = match ev {
            LinkEvent::Connected => ("link", json!({"event": "connected", "status": status})),
            LinkEvent::Replaced => ("link", json!({"event": "replaced", "status": status})),
            LinkEvent::Intruder => ("link", json!({"event": "intruder", "status": status})),
            LinkEvent::Rejected => ("link", json!({"event": "rejected", "status": status})),
            LinkEvent::Disconnected => ("link", json!({"event": "disconnected", "status": status})),
            LinkEvent::Identity(d) => (
                "link",
                json!({"event": "identity", "status": status, "detail": d}),
            ),
            LinkEvent::SettingsChanged => ("settings", json!({"source": "external"})),
        };
        hub.publish(topic, &data);
    }
}

#[cfg(test)]
mod tests;
