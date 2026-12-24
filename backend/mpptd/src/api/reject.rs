//! Rifiuti (4xx) senza reset: hyper, se la risposta parte col corpo della richiesta non letto, chiude il socket e il
//! client può ricevere `ConnectionReset` al posto dello stato. Qui il corpo avanzato si legge e si butta prima di
//! rispondere, con un tetto di byte e di tempo: oltre, si risponde e si chiude.

#[cfg(test)]
mod tests;

use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, BodyDataStream, Bytes, HttpBody};
use axum::extract::Request;
use axum::http::{header, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use futures_core::Stream;

/// Quanto si legge al più di un corpo rifiutato: oltre il limite di axum (2 MiB), così anche il 413 arriva intero.
const MAX_BYTES: usize = 8 * 1024 * 1024;
/// Quanto si aspetta al più un corpo rifiutato.
const MAX_TIME: Duration = Duration::from_secs(2);

/// Il corpo della richiesta, prestato al gestore: quello che non legge resta qui.
struct Shared {
    body: Mutex<BodyDataStream>,
    read: AtomicBool,
}

struct Lent(Arc<Shared>);

impl Stream for Lent {
    type Item = Result<Bytes, axum::Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.read.store(true, Ordering::Relaxed);
        let mut body = self.0.body.lock().expect("corpo avvelenato");
        Pin::new(&mut *body).poll_next(cx)
    }
}

/// `true` se il corpo è finito entro il tetto di byte.
async fn discard(mut body: Lent) -> bool {
    let mut left = MAX_BYTES;
    loop {
        match std::future::poll_fn(|cx| Pin::new(&mut body).poll_next(cx)).await {
            None => return true,
            Some(Err(_)) => return false,
            Some(Ok(b)) => match left.checked_sub(b.len()) {
                Some(n) => left = n,
                None => return false,
            },
        }
    }
}

/// Middleware del router intero (fallback compreso).
pub async fn drain_rejected(req: Request, next: Next) -> Response {
    if req.body().is_end_stream() {
        return next.run(req).await;
    }
    let expects_continue = req.headers().contains_key(header::EXPECT);
    let (parts, body) = req.into_parts();
    let shared = Arc::new(Shared {
        body: Mutex::new(body.into_data_stream()),
        read: AtomicBool::new(false),
    });
    let req = Request::from_parts(parts, Body::from_stream(Lent(shared.clone())));
    let mut res = next.run(req).await;
    // Con `Expect: 100-continue` e nessuna lettura il client non ha mandato il corpo: non lo si chiede.
    let unsent = expects_continue && !shared.read.load(Ordering::Relaxed);
    if res.status().is_client_error() && !unsent {
        let done = tokio::time::timeout(MAX_TIME, discard(Lent(shared))).await;
        if done != Ok(true) {
            res.headers_mut()
                .insert(header::CONNECTION, HeaderValue::from_static("close"));
        }
    }
    res
}
