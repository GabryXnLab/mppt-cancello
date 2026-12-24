//! Server HTTP del servizio, al posto di `axum::serve`, che non mette scadenze né tetti: un client lento (anche senza
//! token) poteva tenere aperte connessioni e gestori per sempre. Le scadenze valgono su ciò che il client deve ancora
//! mandare (intestazioni e corpo) e su ciò che non ritira: le risposte lunghe ma lette, come gli SSE, non scadono.

use std::future::Future;
use std::io;
use std::pin::{pin, Pin};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::Body;
use axum::Router;
use hyper::body::{Body as HttpBody, Bytes, Frame, Incoming, SizeHint};
use hyper::server::conn::http1;
use hyper::service::{service_fn, Service};
use hyper::Request;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use socket2::SockRef;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};
use tokio::time::{sleep, Sleep};

/// Buffer d'invio per connessione: il kernel segnala spazio solo quando se ne libera circa un terzo, quindi con quelli
/// automatici (MB) un client lento ma vivo sembrerebbe fermo.
const SEND_BUFFER: usize = 128 << 10;

#[derive(Clone, Copy)]
pub struct Limits {
    /// Tempo per mandare tutte le intestazioni; su una connessione tenuta aperta vale anche per l'attesa della
    /// richiesta successiva.
    pub header: Duration,
    /// Tempo totale (non fra un pezzo e l'altro, sennò basta un byte ogni tanto) per mandare il corpo.
    pub body: Duration,
    /// Tempo con la risposta ferma (buffer pieni e il client non ritira): senza, chi chiede e non legge tiene il posto
    /// per sempre.
    pub write: Duration,
    /// Connessioni contemporanee: oltre, le nuove aspettano nella coda del sistema.
    pub connections: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            header: Duration::from_secs(30),
            body: Duration::from_secs(30),
            write: Duration::from_secs(30),
            connections: 256,
        }
    }
}

/// Corpo della richiesta con scadenza: chi lo legge riceve un errore, e hyper chiude la connessione dopo la risposta.
struct Deadline {
    inner: Incoming,
    timer: Pin<Box<Sleep>>,
}

impl HttpBody for Deadline {
    type Data = Bytes;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        if let Poll::Ready(frame) = Pin::new(&mut self.inner).poll_frame(cx) {
            return Poll::Ready(frame.map(|r| r.map_err(Into::into)));
        }
        self.timer
            .as_mut()
            .poll(cx)
            .map(|()| Some(Err("corpo della richiesta troppo lento".into())))
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

/// Connessione che va in errore se una scrittura resta ferma oltre `limit`.
struct WriteDeadline {
    inner: TcpStream,
    limit: Duration,
    /// Presente solo mentre una scrittura è ferma.
    stalled: Option<Pin<Box<Sleep>>>,
}

impl WriteDeadline {
    fn check(
        &mut self,
        cx: &mut Context<'_>,
        written: Poll<io::Result<usize>>,
    ) -> Poll<io::Result<usize>> {
        if written.is_ready() {
            self.stalled = None;
            return written;
        }
        let limit = self.limit;
        self.stalled
            .get_or_insert_with(|| Box::pin(sleep(limit)))
            .as_mut()
            .poll(cx)
            .map(|()| Err(io::ErrorKind::TimedOut.into()))
    }
}

impl AsyncRead for WriteDeadline {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for WriteDeadline {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let r = Pin::new(&mut self.inner).poll_write(cx, buf);
        self.check(cx, r)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        let r = Pin::new(&mut self.inner).poll_write_vectored(cx, bufs);
        self.check(cx, r)
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Serve `app` finché `shutdown` non finisce; poi non accetta più e aspetta la fine delle connessioni aperte.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    limits: Limits,
    shutdown: impl Future<Output = ()>,
) {
    let slots = Arc::new(Semaphore::new(limits.connections));
    let (stop, stopped) = watch::channel(());
    let mut shutdown = pin!(shutdown);
    loop {
        // Il posto si prende prima di accettare: oltre il tetto non si spendono descrittori di file.
        let next = async {
            let slot = slots
                .clone()
                .acquire_owned()
                .await
                .expect("semaforo mai chiuso");
            (slot, accept(&listener).await)
        };
        let (slot, stream) = tokio::select! {
            n = next => n,
            () = &mut shutdown => break,
        };
        let (app, stopped) = (app.clone(), stopped.clone());
        tokio::spawn(async move {
            connection(stream, app, limits, stopped).await;
            drop(slot);
        });
    }
    drop(listener);
    drop(stopped);
    let _ = stop.send(());
    stop.closed().await;
}

async fn accept(listener: &TcpListener) -> TcpStream {
    use io::ErrorKind::{ConnectionAborted, ConnectionRefused, ConnectionReset};
    loop {
        match listener.accept().await {
            Ok((stream, _)) => return stream,
            // Come `axum::serve`: l'errore della singola connessione si ignora, gli altri (es. descrittori
            // finiti) si riprovano con calma.
            Err(e)
                if matches!(
                    e.kind(),
                    ConnectionAborted | ConnectionRefused | ConnectionReset
                ) => {}
            Err(e) => {
                eprintln!("http accept: {e}");
                sleep(Duration::from_secs(1)).await;
            }
        }
    }
}

async fn connection(
    stream: TcpStream,
    app: Router,
    limits: Limits,
    mut stopped: watch::Receiver<()>,
) {
    let app = TowerToHyperService::new(app);
    let service = service_fn(move |req: Request<Incoming>| {
        app.call(req.map(|inner| {
            Body::new(Deadline {
                inner,
                timer: Box::pin(sleep(limits.body)),
            })
        }))
    });
    if let Err(e) = SockRef::from(&stream).set_send_buffer_size(SEND_BUFFER) {
        eprintln!("http buffer d'invio: {e}");
    }
    let stream = WriteDeadline {
        inner: stream,
        limit: limits.write,
        stalled: None,
    };
    let mut conn = pin!(http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(limits.header)
        .serve_connection(TokioIo::new(stream), service));
    // Gli errori di una connessione (client sparito, scadenza) riguardano solo lei.
    tokio::select! {
        _ = conn.as_mut() => return,
        _ = stopped.changed() => conn.as_mut().graceful_shutdown(),
    }
    let _ = conn.await;
}

#[cfg(test)]
mod tests;
