//! Listener dell'Elfin (TCP client verso di noi): registrazione, sostituzione, identità (ARCHITETTURA §2).
//! Stessa porta per TLS e chiaro: il primo byte `0x16` (ClientHello) avvia l'handshake rustls (be-60).

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ampinvt::decode::{decode_b2, decode_b3};
use ampinvt::frame::{ReadKind, Request, Response};
use socket2::{SockRef, TcpKeepalive};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};
use tokio::net::TcpListener;
#[cfg(test)]
use tokio::net::TcpStream;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::{timeout, timeout_at, Instant};
use tokio_rustls::TlsAcceptor;

use super::bus::{self, BusConfig, Priority};
use super::state::{Link, LinkEvent, Status};

/// Registrazione: tetto del primo pacchetto (ARCHITETTURA §2).
const MAX_FIRST_PACKET: usize = 4096;

/// Primo byte di un record TLS di handshake (ClientHello).
const TLS_HANDSHAKE: u8 = 0x16;

#[derive(Clone)]
pub struct ListenerConfig {
    /// Codice di registrazione (dal parametro `register_code` del modulo; mai nel repo).
    pub register_code: Vec<u8>,
    pub register_timeout: Duration,
    pub max_unregistered: usize,
    /// Tetto per indirizzo: un solo IP non può occupare tutti i posti (be-65b).
    pub max_unregistered_per_ip: usize,
    /// Attesa della risposta della vecchia connessione quando ne arriva una nuova.
    pub probe_timeout: Duration,
    pub keepalive: Duration,
    pub bus: BusConfig,
    /// Se presente, le connessioni che iniziano con un ClientHello passano da rustls.
    pub tls: Option<Arc<rustls::ServerConfig>>,
}

impl ListenerConfig {
    pub fn new(register_code: impl Into<Vec<u8>>) -> Self {
        Self {
            register_code: register_code.into(),
            register_timeout: Duration::from_secs(10),
            max_unregistered: 4,
            max_unregistered_per_ip: 2,
            probe_timeout: Duration::from_secs(3),
            keepalive: Duration::from_secs(60),
            bus: BusConfig::default(),
            tls: None,
        }
    }
}

/// Posto di una connessione non ancora registrata: globale e per IP, liberato al drop.
struct Slot {
    _permit: OwnedSemaphorePermit,
    ip: IpAddr,
    per_ip: Arc<Mutex<HashMap<IpAddr, usize>>>,
}

impl Slot {
    fn take(
        slots: &Arc<Semaphore>,
        per_ip: &Arc<Mutex<HashMap<IpAddr, usize>>>,
        ip: IpAddr,
        max_per_ip: usize,
    ) -> Option<Slot> {
        let permit = slots.clone().try_acquire_owned().ok()?;
        let mut m = per_ip.lock().unwrap();
        let n = m.entry(ip).or_insert(0);
        if *n >= max_per_ip {
            return None;
        }
        *n += 1;
        Some(Slot {
            _permit: permit,
            ip,
            per_ip: per_ip.clone(),
        })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut m = self.per_ip.lock().unwrap();
        if let Some(n) = m.get_mut(&self.ip) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.ip);
            }
        }
    }
}

/// Confronto a tempo costante (dipende dalla lunghezza, non dal contenuto).
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Accetta connessioni finché il listener vive.
pub async fn run(listener: TcpListener, cfg: ListenerConfig, link: Arc<Link>) {
    let cfg = Arc::new(cfg);
    let slots = Arc::new(Semaphore::new(cfg.max_unregistered));
    let per_ip = Arc::new(Mutex::new(HashMap::new()));
    loop {
        let Ok((stream, peer)) = listener.accept().await else {
            continue;
        };
        // Oltre il tetto di connessioni non registrate (globale o dello stesso IP) si chiude subito.
        let ip = peer.ip().to_canonical();
        let Some(permit) = Slot::take(&slots, &per_ip, ip, cfg.max_unregistered_per_ip) else {
            link.count(&link.rejected);
            link.emit(LinkEvent::Rejected);
            continue;
        };
        let (cfg, link) = (cfg.clone(), link.clone());
        tokio::spawn(async move {
            let _ = SockRef::from(&stream)
                .set_tcp_keepalive(&TcpKeepalive::new().with_time(cfg.keepalive));
            // Un solo tempo per primo byte, handshake e codice: il posto resta occupato al più `register_timeout`.
            let deadline = Instant::now() + cfg.register_timeout;
            // Solo sbirciato: il byte resta nello stream (nel caso plain è l'inizio del codice).
            let mut first = [0u8; 1];
            let hello = match timeout_at(deadline, stream.peek(&mut first)).await {
                Ok(Ok(1)) => first[0] == TLS_HANDSHAKE,
                _ => return reject(&link, permit),
            };
            match cfg.tls.clone().filter(|_| hello) {
                Some(tls) => {
                    let hs = timeout_at(deadline, TlsAcceptor::from(tls).accept(stream));
                    match hs.await {
                        Ok(Ok(s)) => session(s, true, deadline, &cfg, &link, permit).await,
                        _ => reject(&link, permit),
                    }
                }
                None => session(stream, false, deadline, &cfg, &link, permit).await,
            }
        });
    }
}

fn reject(link: &Link, permit: Slot) {
    drop(permit);
    link.count(&link.rejected);
    link.emit(LinkEvent::Rejected);
}

/// Registrazione e ammissione su un flusso già pronto (TLS o chiaro).
async fn session<T>(
    io: T,
    tls: bool,
    deadline: Instant,
    cfg: &ListenerConfig,
    link: &Arc<Link>,
    permit: Slot,
) where
    T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let registered = register(io, &cfg.register_code, deadline).await;
    drop(permit);
    match registered {
        Some(io) => admit(io, tls, cfg, link).await,
        None => {
            link.count(&link.rejected);
            link.emit(LinkEvent::Rejected);
        }
    }
}

/// Primo pacchetto entro `deadline`: deve essere esattamente il codice.
async fn register<T: AsyncRead + Unpin>(
    mut stream: T,
    code: &[u8],
    deadline: Instant,
) -> Option<T> {
    let mut buf = vec![0u8; MAX_FIRST_PACKET];
    let n = timeout_at(deadline, stream.read(&mut buf))
        .await
        .ok()?
        .ok()?;
    ct_eq(&buf[..n], code).then_some(stream)
}

/// Connessione registrata: se la vecchia risponde la nuova è un intruso, altrimenti subentra.
async fn admit<T>(stream: T, tls: bool, cfg: &ListenerConfig, link: &Arc<Link>)
where
    T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    if let Some(old) = link.bus() {
        let probe = old.request(
            Request::Read(ReadKind::B3),
            Priority::Interactive,
            cfg.probe_timeout,
        );
        if matches!(timeout(cfg.probe_timeout, probe).await, Ok(Ok(_))) {
            link.count(&link.intruders);
            link.emit(LinkEvent::Intruder);
            return;
        }
        link.emit(LinkEvent::Replaced);
    }
    let (bus, join) = bus::spawn(stream, cfg.bus);
    let id = link.install(bus.clone(), join.abort_handle());
    link.set_tls(tls);
    link.set_status_if_current(id, Status::Online);
    link.emit(LinkEvent::Connected);
    let identity = tokio::spawn({
        let (link, bus, timeout) = (link.clone(), bus.clone(), cfg.bus.response_timeout);
        async move { check_identity(&link, &bus, timeout).await }
    });
    let mut state = bus.watch_state();
    tokio::pin!(join);
    loop {
        tokio::select! {
            _ = &mut join => break,
            ch = state.changed() => {
                if ch.is_err() { break; }
                let s: Status = (*state.borrow_and_update()).into();
                link.set_status_if_current(id, s);
            }
        }
    }
    identity.abort();
    link.remove(id);
}

/// A ogni connessione: `B2` e `B3` contro l'ultima istantanea. Se le letture falliscono nessun verdetto
/// (il regolatore è muto: lo dice lo stato `silent`).
async fn check_identity(link: &Link, bus: &bus::BusHandle, response_timeout: Duration) {
    let wait = response_timeout * 2;
    let read = |k| bus.request(Request::Read(k), Priority::Interactive, wait);
    let (Ok(Response::Read(_, b2)), Ok(Response::Read(_, b3))) =
        (read(ReadKind::B2).await, read(ReadKind::B3).await)
    else {
        return;
    };
    let (Ok(s), Ok(rt)) = (decode_b2(&b2), decode_b3(&b3)) else {
        return;
    };
    if let Err(why) = link.check_identity(&s, rt.total_wh, Instant::now()) {
        link.emit(LinkEvent::Identity(why));
    }
}

#[cfg(test)]
mod tests;
