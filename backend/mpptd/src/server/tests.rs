//! Socket veri su loopback a porta effimera, con scadenze accorciate.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::Bytes;
use axum::response::sse::{Event, Sse};
use axum::routing::{get, post};
use axum::Router;
use futures_core::Stream;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

use super::{serve, Limits};

/// Margine largo: oltre questo, «non succede mai».
const PATIENCE: Duration = Duration::from_secs(5);
const SHORT: Duration = Duration::from_millis(300);
const LONG: Duration = Duration::from_secs(60);
/// Ben oltre i buffer del socket su loopback.
const BIG: usize = 64 << 20;
const GET_OK: &[u8] = b"GET /ok HTTP/1.1\r\nHost: x\r\n\r\n";

struct Rx(mpsc::Receiver<Result<Event, Infallible>>);

impl Stream for Rx {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.poll_recv(cx)
    }
}

/// Due eventi, il secondo ben oltre le scadenze.
async fn events() -> Sse<Rx> {
    let (tx, rx) = mpsc::channel(2);
    tokio::spawn(async move {
        let _ = tx.send(Ok(Event::default().data("uno"))).await;
        sleep(SHORT * 4).await;
        let _ = tx.send(Ok(Event::default().data("due"))).await;
    });
    Sse::new(Rx(rx))
}

async fn start(limits: Limits) -> (SocketAddr, oneshot::Sender<()>, JoinHandle<()>) {
    let app = Router::new()
        .route("/ok", get(|| async { "ok" }))
        .route(
            "/echo",
            post(|body: Bytes| async move {
                // Il gestore può metterci più della scadenza del corpo: vale solo per la lettura.
                sleep(SHORT * 2).await;
                body
            }),
        )
        .route("/big", get(|| async { vec![b'x'; BIG] }))
        .route("/events", get(events));
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    let server = tokio::spawn(serve(l, app, limits, async move {
        let _ = stopped.await;
    }));
    (addr, stop, server)
}

fn limits(header: Duration, body: Duration, connections: usize) -> Limits {
    Limits {
        header,
        body,
        write: SHORT,
        connections,
    }
}

async fn send(addr: SocketAddr, bytes: &[u8]) -> TcpStream {
    let mut s = TcpStream::connect(addr).await.unwrap();
    s.write_all(bytes).await.unwrap();
    s
}

/// Legge finché compare `needle`.
async fn read_until(s: &mut TcpStream, needle: &str) -> String {
    let mut got = Vec::new();
    let mut buf = [0; 1024];
    loop {
        let text = String::from_utf8_lossy(&got).into_owned();
        if text.contains(needle) {
            return text;
        }
        let n = timeout(PATIENCE, s.read(&mut buf))
            .await
            .unwrap_or_else(|_| panic!("manca `{needle}` in {text:?}"))
            .unwrap();
        assert!(n > 0, "chiusa senza `{needle}`: {text:?}");
        got.extend_from_slice(&buf[..n]);
    }
}

/// Aspetta che il server chiuda (fine del flusso o reset).
async fn closed(s: &mut TcpStream) {
    let mut buf = [0; 1024];
    timeout(PATIENCE, async {
        while matches!(s.read(&mut buf).await, Ok(n) if n > 0) {}
    })
    .await
    .expect("il server tiene aperta la connessione");
}

#[tokio::test]
async fn intestazioni_mai_finite_chiudono_la_connessione() {
    let (addr, _stop, _server) = start(limits(SHORT, LONG, 8)).await;
    for partial in [&b""[..], b"GET /ok HTTP/1.1\r\nHost: x\r\n"] {
        let mut s = send(addr, partial).await;
        closed(&mut s).await;
    }
}

#[tokio::test]
async fn oltre_il_tetto_di_connessioni_si_aspetta_un_posto() {
    let (addr, _stop, _server) = start(limits(LONG, LONG, 2)).await;
    let first = send(addr, b"").await;
    let _second = send(addr, b"").await;
    let mut third = send(addr, GET_OK).await;
    let mut buf = [0; 64];
    assert!(
        timeout(SHORT, third.read(&mut buf)).await.is_err(),
        "servita oltre il tetto"
    );
    drop(first);
    read_until(&mut third, "200 OK").await;
}

/// Chi chiede e non ritira la risposta non tiene il posto per sempre.
#[tokio::test]
async fn risposta_mai_letta_libera_il_posto() {
    let (addr, _stop, _server) = start(limits(LONG, LONG, 1)).await;
    let _mute = send(addr, b"GET /big HTTP/1.1\r\nHost: x\r\n\r\n").await;
    let mut next = send(addr, GET_OK).await;
    read_until(&mut next, "200 OK").await;
}

/// Guardia: una risposta grande letta piano, ma letta, arriva intera anche oltre la scadenza.
#[tokio::test]
async fn risposta_letta_piano_arriva_intera() {
    let (addr, _stop, _server) = start(Limits {
        write: Duration::from_secs(1),
        ..limits(LONG, LONG, 1)
    })
    .await;
    let req = b"GET /big HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n";
    let mut s = send(addr, req).await;
    let mut buf = vec![0; 256 << 10];
    let mut got = 0;
    let begin = tokio::time::Instant::now();
    loop {
        let n = timeout(PATIENCE, s.read(&mut buf)).await.unwrap().unwrap();
        if n == 0 {
            break;
        }
        got += n;
        if begin.elapsed() < Duration::from_millis(2500) {
            sleep(Duration::from_millis(100)).await;
        }
    }
    assert!(got > BIG, "{got}");
    assert!(begin.elapsed() > Duration::from_secs(2));
}

/// Un byte ogni tanto: senza scadenza totale il gestore aspetterebbe per sempre.
#[tokio::test]
async fn corpo_a_contagocce_scade() {
    let (addr, _stop, _server) = start(limits(LONG, SHORT, 8)).await;
    let head = b"POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\n";
    let mut s = send(addr, head).await;
    let mut got = Vec::new();
    let mut buf = [0; 1024];
    timeout(PATIENCE, async {
        loop {
            tokio::select! {
                r = s.read(&mut buf) => match r {
                    Ok(n) if n > 0 => got.extend_from_slice(&buf[..n]),
                    _ => break,
                },
                () = sleep(SHORT / 3) => {
                    let _ = s.write_all(b"x").await;
                }
            }
        }
    })
    .await
    .expect("il corpo lento non scade");
    let text = String::from_utf8_lossy(&got);
    assert!(text.starts_with("HTTP/1.1 400"), "{text:?}");
}

/// Guardia: corpo intero, gestore lento e seconda richiesta sulla stessa connessione.
#[tokio::test]
async fn richieste_normali_non_scadono() {
    let (addr, _stop, _server) = start(limits(SHORT * 4, SHORT, 8)).await;
    let mut s = send(
        addr,
        b"POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nciao!",
    )
    .await;
    read_until(&mut s, "ciao!").await;
    s.write_all(GET_OK).await.unwrap();
    read_until(&mut s, "200 OK").await;
}

/// Guardia: le scadenze non toccano le risposte lunghe.
#[tokio::test]
async fn sse_non_scade() {
    let (addr, _stop, _server) = start(limits(SHORT, SHORT, 8)).await;
    let mut s = send(addr, b"GET /events HTTP/1.1\r\nHost: x\r\n\r\n").await;
    read_until(&mut s, "data: due").await;
}

/// Guardia: lo spegnimento chiude le connessioni in attesa e finisce.
#[tokio::test]
async fn spegnimento_ordinato() {
    let (addr, stop, server) = start(limits(LONG, LONG, 8)).await;
    let mut s = send(addr, GET_OK).await;
    read_until(&mut s, "200 OK").await;
    stop.send(()).unwrap();
    closed(&mut s).await;
    timeout(PATIENCE, server)
        .await
        .expect("non finisce")
        .unwrap();
}
