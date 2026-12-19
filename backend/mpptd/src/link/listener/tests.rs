use super::*;
use crate::simclient;
use ampinvt::sim::{Fault, SimRegulator};
use std::sync::atomic::Ordering;
use tokio::io::AsyncWriteExt;
use tokio::sync::broadcast::Receiver;

const CODE: &[u8] = b"codice-di-prova";

fn cfg() -> ListenerConfig {
    let mut c = ListenerConfig::new(CODE);
    c.register_timeout = Duration::from_millis(300);
    c.probe_timeout = Duration::from_millis(400);
    c.bus.gap = Duration::from_millis(5);
    c.bus.response_timeout = Duration::from_millis(300);
    c
}

/// Listener su porta effimera di loopback (mai la 2502).
async fn start(cfg: ListenerConfig) -> (std::net::SocketAddr, Arc<Link>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    assert_ne!(addr.port(), 2502);
    let link = Arc::new(Link::new());
    tokio::spawn(run(l, cfg, link.clone()));
    (addr, link)
}

fn elfin(
    addr: std::net::SocketAddr,
    code: &'static [u8],
    sim: SimRegulator,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let _ = simclient::run(&addr.to_string(), code, sim, 1).await;
    })
}

async fn expect(rx: &mut Receiver<LinkEvent>, want: impl Fn(&LinkEvent) -> bool) -> LinkEvent {
    timeout(Duration::from_secs(3), async {
        loop {
            let e = rx.recv().await.unwrap();
            if want(&e) {
                return e;
            }
        }
    })
    .await
    .expect("evento atteso non arrivato")
}

async fn wait_status(link: &Link, s: Status) {
    let mut w = link.watch_status();
    timeout(Duration::from_secs(3), w.wait_for(|x| *x == s))
        .await
        .expect("stato atteso non raggiunto")
        .unwrap();
}

#[test]
fn constant_time_compare() {
    assert!(ct_eq(b"abc", b"abc"));
    assert!(!ct_eq(b"abc", b"abd") && !ct_eq(b"abc", b"abcd") && !ct_eq(b"", b"a"));
}

#[tokio::test]
async fn registered_elfin_goes_online_and_answers() {
    let (addr, link) = start(cfg()).await;
    assert_eq!(link.status(), Status::Offline);
    let _e = elfin(addr, CODE, SimRegulator::new());
    wait_status(&link, Status::Online).await;
    let r = link
        .bus()
        .unwrap()
        .request(
            Request::Read(ReadKind::B3),
            Priority::Poll,
            Duration::from_secs(2),
        )
        .await;
    assert!(matches!(r, Ok(Response::Read(ReadKind::B3, _))));
}

#[tokio::test]
async fn wrong_code_and_silence_are_rejected() {
    let (addr, link) = start(cfg()).await;
    let mut rx = link.subscribe();
    // codice sbagliato, e il vecchio criterio «contiene il codice» non basta più
    let mut s = TcpStream::connect(addr).await.unwrap();
    s.write_all(b"prefisso-codice-di-prova").await.unwrap();
    expect(&mut rx, |e| *e == LinkEvent::Rejected).await;
    // nessun pacchetto entro il tempo
    let _silent = TcpStream::connect(addr).await.unwrap();
    expect(&mut rx, |e| *e == LinkEvent::Rejected).await;
    assert_eq!(link.rejected.load(Ordering::Relaxed), 2);
    assert_eq!(link.status(), Status::Offline);
}

#[tokio::test]
async fn unregistered_connections_are_capped() {
    let mut c = cfg();
    c.register_timeout = Duration::from_secs(5);
    c.max_unregistered_per_ip = 8;
    let (addr, link) = start(c).await;
    let mut rx = link.subscribe();
    let _held: Vec<TcpStream> = futures_connect(addr, 4).await;
    let _fifth = TcpStream::connect(addr).await.unwrap();
    expect(&mut rx, |e| *e == LinkEvent::Rejected).await;
    assert_eq!(link.rejected.load(Ordering::Relaxed), 1);
}

/// be-65b: due connessioni lente dallo stesso IP bastano a chiuderlo fuori, non a chiudere fuori gli altri;
/// l'Elfin già registrato dallo stesso IP non conta.
#[tokio::test]
async fn unregistered_connections_are_capped_per_ip() {
    let mut c = cfg();
    c.register_timeout = Duration::from_secs(5);
    let (addr, link) = start(c).await;
    let mut rx = link.subscribe();
    let _e = elfin(addr, CODE, SimRegulator::new());
    wait_status(&link, Status::Online).await;
    let _held: Vec<TcpStream> = futures_connect(addr, 2).await;
    let _third = TcpStream::connect(addr).await.unwrap();
    expect(&mut rx, |e| *e == LinkEvent::Rejected).await;
    assert_eq!(link.rejected.load(Ordering::Relaxed), 1);
    // Da un altro indirizzo di loopback si entra ancora (il codice registra e subentra al posto del vecchio).
    let sock = tokio::net::TcpSocket::new_v4().unwrap();
    sock.bind("127.0.0.2:0".parse().unwrap()).unwrap();
    let mut other = sock.connect(addr).await.unwrap();
    other.write_all(CODE).await.unwrap();
    let e = expect(&mut rx, |e| {
        matches!(
            e,
            LinkEvent::Rejected | LinkEvent::Intruder | LinkEvent::Replaced
        )
    })
    .await;
    assert_eq!(
        e,
        LinkEvent::Intruder,
        "registrato e verificato contro il collegamento vivo"
    );
    assert_eq!(link.rejected.load(Ordering::Relaxed), 1);
}

async fn futures_connect(addr: std::net::SocketAddr, n: usize) -> Vec<TcpStream> {
    let mut v = Vec::new();
    for _ in 0..n {
        v.push(TcpStream::connect(addr).await.unwrap());
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    v
}

#[tokio::test]
async fn intruder_with_the_code_does_not_replace_a_live_connection() {
    let (addr, link) = start(cfg()).await;
    let mut rx = link.subscribe();
    let first = elfin(addr, CODE, SimRegulator::new());
    wait_status(&link, Status::Online).await;
    let _intruder = elfin(addr, CODE, SimRegulator::new());
    expect(&mut rx, |e| *e == LinkEvent::Intruder).await;
    assert_eq!(link.intruders.load(Ordering::Relaxed), 1);
    assert!(!first.is_finished());
    let r = link
        .bus()
        .unwrap()
        .request(
            Request::Read(ReadKind::B3),
            Priority::Poll,
            Duration::from_secs(2),
        )
        .await;
    assert!(r.is_ok());
}

#[tokio::test]
async fn silent_connection_is_replaced_by_the_new_one() {
    let (addr, link) = start(cfg()).await;
    let mut rx = link.subscribe();
    // La prima si registra ma non risponde mai (Elfin dopo un cambio di NAT).
    let mut dead = TcpStream::connect(addr).await.unwrap();
    dead.write_all(CODE).await.unwrap();
    wait_status(&link, Status::Online).await;
    let _new = elfin(addr, CODE, SimRegulator::new());
    expect(&mut rx, |e| *e == LinkEvent::Replaced).await;
    let r = timeout(Duration::from_secs(3), async {
        loop {
            if let Some(b) = link.bus() {
                if let Ok(r) = b
                    .request(
                        Request::Read(ReadKind::B3),
                        Priority::Poll,
                        Duration::from_secs(1),
                    )
                    .await
                {
                    return r;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("la nuova connessione non risponde");
    assert!(matches!(r, Response::Read(ReadKind::B3, _)));
}

#[tokio::test]
async fn disconnect_goes_offline() {
    let (addr, link) = start(cfg()).await;
    let mut rx = link.subscribe();
    let e = elfin(addr, CODE, SimRegulator::new());
    wait_status(&link, Status::Online).await;
    e.abort();
    expect(&mut rx, |e| *e == LinkEvent::Disconnected).await;
    assert_eq!(link.status(), Status::Offline);
}

#[tokio::test]
async fn changed_identity_is_flagged_until_confirmed() {
    let (addr, link) = start(cfg()).await;
    let mut rx = link.subscribe();
    let first = elfin(addr, CODE, SimRegulator::new());
    expect(&mut rx, |e| matches!(e, LinkEvent::Connected)).await;
    // Lascia che il controllo d'identità della prima connessione termini.
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(link.identity_ok());
    first.abort();
    expect(&mut rx, |e| *e == LinkEvent::Disconnected).await;
    // Stesso contatore ma energia totale scesa: un altro dispositivo.
    let mut other = SimRegulator::new();
    other.set_total_wh(50_000);
    let _second = elfin(addr, CODE, other);
    let e = expect(&mut rx, |e| matches!(e, LinkEvent::Identity(_))).await;
    assert!(matches!(e, LinkEvent::Identity(m) if m.contains("sceso")));
    assert!(!link.identity_ok());
    link.confirm_identity();
    assert!(link.identity_ok());
}

#[tokio::test]
async fn silent_regulator_makes_the_link_silent() {
    let (addr, link) = start(cfg()).await;
    let mut sim = SimRegulator::new();
    for _ in 0..10 {
        sim.inject(Fault::Silence);
    }
    let _e = elfin(addr, CODE, sim);
    wait_status(&link, Status::Online).await;
    // I controlli d'identità consumano le prime due richieste mute: bastano tre timeout di fila in tutto.
    let bus = link.bus().unwrap();
    for _ in 0..3 {
        let _ = bus
            .request(
                Request::Read(ReadKind::B3),
                Priority::Poll,
                Duration::from_secs(5),
            )
            .await;
    }
    wait_status(&link, Status::Silent).await;
}
