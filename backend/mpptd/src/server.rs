//! Server HTTP del servizio. Per ora è `axum::serve` così com'è: i test di `server/tests.rs` ne mostrano i difetti.

use std::future::Future;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;

#[derive(Clone, Copy)]
pub struct Limits {
    pub header: Duration,
    pub body: Duration,
    pub connections: usize,
}

pub async fn serve(
    listener: TcpListener,
    app: Router,
    _limits: Limits,
    shutdown: impl Future<Output = ()> + Send + 'static,
) {
    let _ = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await;
}

#[cfg(test)]
mod tests;
