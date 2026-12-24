//! API HTTP (ARCHITETTURA §5): `/health`, `/metrics` e `/api/v1/meta` senza token, il resto con `Principal`;
//! errori `application/problem+json`.

mod access;
pub mod actions;
#[cfg(test)]
mod auth_tests;
mod channels;
mod device_info;
mod history;
mod link;
mod macros;
mod notify;
pub mod openapi;
mod profiles;
mod read;
mod reject;
mod rules;
mod scripts;
mod site;
pub mod stream;

use std::sync::{Arc, Mutex};

use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde_json::json;

use crate::auth::{Auth, AuthError, Principal};
use crate::events::Hub;
use crate::link::state::{Link, Status};
use crate::metrics;
use crate::notify::Notifier;
use crate::poll::{unix_now, Poller, SharedStore};

#[derive(Clone)]
pub struct AppState {
    pub link: Arc<Link>,
    /// Poller del collegamento corrente (ne nasce uno per connessione).
    pub poller: Arc<Mutex<Option<Poller>>>,
    pub store: SharedStore,
    pub tz: String,
    pub started: i64,
    pub auth: Arc<Auth>,
    pub notifier: Arc<Notifier>,
    pub events: Hub,
    /// Piani in attesa di conferma e configurazione di sito/limiti (be-42).
    pub control: Arc<actions::Control>,
}

impl AppState {
    pub(crate) fn poller(&self) -> Option<Poller> {
        self.poller.lock().expect("stato avvelenato").clone()
    }
}

pub fn problem(status: StatusCode, title: &str, detail: &str) -> Response {
    let body =
        json!({"type": "about:blank", "title": title, "status": status.as_u16(), "detail": detail});
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        body.to_string(),
    )
        .into_response()
}

impl From<AuthError> for Response {
    fn from(e: AuthError) -> Self {
        match e {
            AuthError::Unauthenticated(d) => {
                let mut r = problem(StatusCode::UNAUTHORIZED, "non autenticato", &d);
                r.headers_mut().insert(
                    header::WWW_AUTHENTICATE,
                    "Bearer".parse().expect("costante"),
                );
                r
            }
            AuthError::Forbidden(code, d) => {
                actions::problem_code(StatusCode::FORBIDDEN, "non permesso", code, &d)
            }
            AuthError::Internal(d) => {
                problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", &d)
            }
        }
    }
}

impl FromRequestParts<AppState> for Principal {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Response> {
        let header = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let (auth, store) = (st.auth.clone(), st.store.clone());
        tokio::task::spawn_blocking(move || {
            auth.authenticate(&store, header.as_deref(), unix_now())
        })
        .await
        .map_err(|e| AuthError::Internal(e.to_string()))
        .and_then(|r| r)
        .map_err(Response::from)
    }
}

pub(crate) fn link_name(s: Status) -> &'static str {
    match s {
        Status::Offline => "offline",
        Status::Online => "online",
        Status::Silent => "silent",
    }
}

/// Sano = archivio scrivibile; il collegamento è un campo, mai la salute.
async fn health(State(st): State<AppState>) -> Response {
    let writable = st
        .store
        .lock()
        .map_err(|_| "archivio avvelenato".to_string())
        .and_then(|s| {
            s.kv_set("health", &unix_now().to_string())
                .map_err(|e| e.to_string())
        });
    match writable {
        Ok(()) => {
            Json(json!({"status": "ok", "link": link_name(st.link.status())})).into_response()
        }
        Err(e) => problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "archivio non scrivibile",
            &e,
        ),
    }
}

async fn metrics_page(State(st): State<AppState>) -> Response {
    let snap = st.poller().map(|p| p.snapshot(unix_now()));
    let bus = st.link.bus();
    let input = metrics::Input {
        snap: snap.as_ref(),
        status: st.link.status(),
        bytes: bus.as_ref().map(|b| {
            let c = b.bytes();
            (
                c.tx.load(std::sync::atomic::Ordering::Relaxed),
                c.rx.load(std::sync::atomic::Ordering::Relaxed),
            )
        }),
        frames: metrics::frame_counts(&bus.as_ref().map(|b| b.frames()).unwrap_or_default()),
        rejected: metrics::rejected(&st.link),
        tls: st.link.is_tls(),
        conns: metrics::conns(&st.link),
    };
    (
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        metrics::render(&input),
    )
        .into_response()
}

async fn meta(State(st): State<AppState>) -> Response {
    let schema = st.store.lock().ok().and_then(|s| s.schema_version().ok());
    Json(json!({
        "name": "mpptd",
        "version": env!("CARGO_PKG_VERSION"),
        "schema_version": schema,
        "tz": st.tz,
        "started_at": st.started,
    }))
    .into_response()
}

async fn openapi_json() -> Response {
    Json(openapi::document()).into_response()
}

async fn not_found() -> Response {
    problem(StatusCode::NOT_FOUND, "non trovato", "rotta inesistente")
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_page))
        .route("/api/v1/meta", get(meta))
        .route("/api/v1/openapi.json", get(openapi_json))
        .route("/api/v1/me", get(access::me))
        .route("/api/v1/state", get(read::state))
        .route("/api/v1/link", get(read::link))
        .route("/api/v1/timed", get(read::timed))
        .route(
            "/api/v1/link/identity/confirm",
            post(link::confirm_identity),
        )
        .route("/api/v1/frames", get(read::frames))
        .route("/api/v1/history", get(history::history))
        .route("/api/v1/history/days", get(history::days))
        .route("/api/v1/history/export.csv", get(history::export_csv))
        .route("/api/v1/energy", get(history::energy))
        .route("/api/v1/stream", get(stream::stream))
        .route("/api/v1/device/schema", get(read::device_schema))
        .route("/api/v1/device/info", get(device_info::get))
        .route("/api/v1/device/info/refresh", post(device_info::refresh))
        .route("/api/v1/settings", get(read::settings))
        .route("/api/v1/settings/history", get(read::settings_history))
        .route("/api/v1/settings/refresh", post(read::settings_refresh))
        .route(
            "/api/v1/members",
            get(access::members).put(access::put_member),
        )
        .route(
            "/api/v1/tokens",
            get(access::tokens).post(access::create_token),
        )
        .route("/api/v1/tokens/{id}", delete(access::delete_token))
        .route("/api/v1/alerts", get(notify::alerts))
        .route("/api/v1/alerts/{id}/ack", post(notify::ack))
        .route("/api/v1/notify/test", post(notify::test))
        .route(
            "/api/v1/notify/channels",
            get(channels::get).put(channels::put),
        )
        .route("/api/v1/actions", get(actions::list))
        .route("/api/v1/actions/plan", post(actions::plan))
        .route("/api/v1/actions/{id}", get(actions::one))
        .route("/api/v1/actions/{plan}/apply", post(actions::apply))
        .route("/api/v1/raw", post(actions::raw))
        .route("/api/v1/site", get(site::get))
        .route("/api/v1/profiles", get(profiles::list))
        .route(
            "/api/v1/profiles/{id}",
            get(profiles::get)
                .put(profiles::put)
                .delete(profiles::delete),
        )
        .route("/api/v1/profiles/{id}/plan", post(profiles::plan))
        .route("/api/v1/rules", get(rules::list).post(rules::create))
        .route(
            "/api/v1/rules/{id}",
            get(rules::get).put(rules::put).delete(rules::delete),
        )
        .route("/api/v1/rules/{id}/enable", post(rules::enable))
        .route("/api/v1/rules/{id}/disable", post(rules::disable))
        .route(
            "/api/v1/rules/{id}/dry-run",
            get(rules::dry_run).post(rules::dry_run),
        )
        .route(
            "/api/v1/rules/{id}/replay",
            get(rules::replay).post(rules::replay),
        )
        .route("/api/v1/rules/{id}/runs", get(rules::runs))
        .route("/api/v1/scripts", get(scripts::list).post(scripts::create))
        .route("/api/v1/scripts/check", post(scripts::check))
        .route(
            "/api/v1/scripts/{id}",
            get(scripts::get).put(scripts::put).delete(scripts::delete),
        )
        .route("/api/v1/scripts/{id}/enable", post(scripts::enable))
        .route("/api/v1/scripts/{id}/disable", post(scripts::disable))
        .route(
            "/api/v1/scripts/{id}/dry-run",
            get(scripts::dry_run).post(scripts::dry_run),
        )
        .route("/api/v1/scripts/{id}/runs", get(scripts::runs))
        .route("/api/v1/macros", get(macros::list).post(macros::create))
        .route(
            "/api/v1/macros/{id}",
            get(macros::get).put(macros::put).delete(macros::delete),
        )
        .route("/api/v1/macros/{id}/enable", post(macros::enable))
        .route("/api/v1/macros/{id}/disable", post(macros::disable))
        .route(
            "/api/v1/macros/{id}/dry-run",
            get(macros::dry_run).post(macros::dry_run),
        )
        .route("/api/v1/macros/{id}/plan", post(macros::plan))
        .route("/api/v1/macros/{id}/runs", get(macros::runs))
        .route("/api/v1/automation", get(rules::automation))
        .route("/api/v1/automation/pause", post(rules::pause))
        .route("/api/v1/automation/resume", post(rules::resume))
        .fallback(not_found)
        .layer(axum::middleware::from_fn(reject::drain_rejected))
        .with_state(state)
}
