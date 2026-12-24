//! Bus: attore unico scrittore del trasporto (ARCHITETTURA §2).
//!
//! Tre priorità (`Control` > `Interactive` > `Poll`), una richiesta in volo, pausa fra frame, timeout di risposta,
//! scadenza per richiesta (una richiesta scaduta non parte mai), **nessun ritento**: ogni esito torna a chi ha chiesto.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ampinvt::frame::{Event, FrameReader, Request, Response};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{sleep_until, timeout_at, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Priority {
    /// Comandi e scritture.
    Control,
    /// Letture chieste dall'API.
    Interactive,
    /// Polling periodico.
    Poll,
}

#[derive(Debug, Clone, Copy)]
pub struct BusConfig {
    /// Pausa minima fra la fine di un frame e l'inizio del successivo.
    pub gap: Duration,
    /// Attesa della risposta dopo l'invio.
    pub response_timeout: Duration,
    /// Timeout di fila dopo i quali il collegamento è `Silent`.
    pub silent_after: u32,
    /// Capienza dell'anello dei frame.
    pub ring: usize,
}

impl Default for BusConfig {
    fn default() -> Self {
        Self {
            gap: Duration::from_millis(150),
            response_timeout: Duration::from_secs(3),
            silent_after: 3,
            ring: 256,
        }
    }
}

/// Connessione viva: `Online` (il regolatore risponde) o `Silent` (3 richieste di fila senza risposta).
/// `Offline` è la fine del bus, che il listener vede dal `JoinHandle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkState {
    Online,
    Silent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BusError {
    /// La scadenza è passata prima dell'invio: non è stato inviato nulla.
    Expired,
    /// Frame inviato, nessuna risposta valida entro il timeout.
    Timeout,
    /// Il trasporto è chiuso o ha dato errore.
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Tx,
    Rx,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ok,
    Checksum,
    Timeout,
    /// Byte estranei o frame diverso da quello atteso, scartati.
    Resync,
}

/// Riga dell'anello `frames`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameRecord {
    pub unix_ms: u64,
    pub dir: Direction,
    pub bytes: Vec<u8>,
    pub outcome: Outcome,
}

type Ring = Arc<Mutex<VecDeque<FrameRecord>>>;

/// Byte trasmessi e ricevuti sul collegamento (metriche `link_bytes_{tx,rx}`, tetto mensile del live).
#[derive(Debug, Default)]
pub struct ByteCounters {
    pub tx: AtomicU64,
    pub rx: AtomicU64,
}

impl ByteCounters {
    pub fn total(&self) -> u64 {
        self.tx.load(Ordering::Relaxed) + self.rx.load(Ordering::Relaxed)
    }
}

struct Job {
    req: Request,
    prio: Priority,
    deadline: Instant,
    reply: oneshot::Sender<Result<Response, BusError>>,
}

/// Maniglia verso l'attore: clonabile.
#[derive(Clone)]
pub struct BusHandle {
    tx: mpsc::Sender<Job>,
    state: watch::Receiver<LinkState>,
    ring: Ring,
    bytes: Arc<ByteCounters>,
}

impl BusHandle {
    pub fn bytes(&self) -> &ByteCounters {
        &self.bytes
    }

    /// Accoda una richiesta; `valid_for` è la scadenza dall'accodamento (default dell'API: 10 s).
    pub async fn request(
        &self,
        req: Request,
        prio: Priority,
        valid_for: Duration,
    ) -> Result<Response, BusError> {
        let (reply, rx) = oneshot::channel();
        let job = Job {
            req,
            prio,
            deadline: Instant::now() + valid_for,
            reply,
        };
        self.tx.send(job).await.map_err(|_| BusError::Closed)?;
        rx.await.unwrap_or(Err(BusError::Closed))
    }

    /// L'attore è terminato (trasporto chiuso).
    pub fn is_closed(&self) -> bool {
        self.tx.is_closed()
    }

    /// Attende la fine dell'attore.
    pub async fn closed(&self) {
        self.tx.closed().await;
    }

    pub fn state(&self) -> LinkState {
        *self.state.borrow()
    }

    pub fn watch_state(&self) -> watch::Receiver<LinkState> {
        self.state.clone()
    }

    /// Copia dell'anello, dal più vecchio al più recente.
    pub fn frames(&self) -> Vec<FrameRecord> {
        self.ring
            .lock()
            .expect("anello avvelenato")
            .iter()
            .cloned()
            .collect()
    }
}

/// Avvia l'attore sul trasporto. Il `JoinHandle` termina quando il trasporto si chiude o tutte le maniglie cadono.
pub fn spawn<T>(io: T, cfg: BusConfig) -> (BusHandle, tokio::task::JoinHandle<()>)
where
    T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (tx, rx) = mpsc::channel(64);
    let (state_tx, state) = watch::channel(LinkState::Online);
    let ring: Ring = Arc::default();
    let bytes: Arc<ByteCounters> = Arc::default();
    let actor = Actor {
        io,
        cfg,
        rx,
        state_tx,
        ring: ring.clone(),
        bytes: bytes.clone(),
        reader: FrameReader::new(),
        silent_run: 0,
    };
    (
        BusHandle {
            tx,
            state,
            ring,
            bytes,
        },
        tokio::spawn(actor.run()),
    )
}

struct Actor<T> {
    io: T,
    cfg: BusConfig,
    rx: mpsc::Receiver<Job>,
    state_tx: watch::Sender<LinkState>,
    ring: Ring,
    bytes: Arc<ByteCounters>,
    reader: FrameReader,
    silent_run: u32,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// La risposta attesa a una richiesta: stessa lettura, oppure eco/errore dello stesso comando.
fn is_answer(req: &Request, resp: &Response) -> bool {
    let frame = req.encode();
    let cmd = frame[1];
    match resp {
        Response::Read(k, _) => matches!(req, Request::Read(r) if r == k),
        Response::Echo(e) => !matches!(req, Request::Read(_)) && e[1] == cmd,
        // Per i comandi immediati conta anche l'azione: il rifiuto tardivo di un altro `C0` farebbe credere non
        // eseguito questo, e il suo ritorno a tempo andrebbe perso.
        Response::Error { cmd: c, code, .. } => {
            *c == cmd && (!matches!(req, Request::Command(_)) || *code == frame[2])
        }
    }
}

impl<T: AsyncRead + AsyncWrite + Unpin> Actor<T> {
    fn record(&self, dir: Direction, bytes: &[u8], outcome: Outcome) {
        let c = match dir {
            Direction::Tx => &self.bytes.tx,
            Direction::Rx => &self.bytes.rx,
        };
        c.fetch_add(bytes.len() as u64, Ordering::Relaxed);
        let mut r = self.ring.lock().expect("anello avvelenato");
        if r.len() >= self.cfg.ring {
            r.pop_front();
        }
        r.push_back(FrameRecord {
            unix_ms: now_ms(),
            dir,
            bytes: bytes.to_vec(),
            outcome,
        });
    }

    fn set_state(&self, s: LinkState) {
        self.state_tx
            .send_if_modified(|cur| std::mem::replace(cur, s) != s);
    }

    async fn run(mut self) {
        let mut queues: [VecDeque<Job>; 3] = Default::default();
        let mut last_frame = Instant::now() - self.cfg.gap;
        loop {
            while let Ok(j) = self.rx.try_recv() {
                queues[j.prio as usize].push_back(j);
            }
            let Some(job) = queues.iter_mut().find_map(VecDeque::pop_front) else {
                // A riposo si ascolta anche il trasporto: la chiusura del socket si vede subito, i byte spontanei si scartano.
                let mut buf = [0u8; 256];
                tokio::select! {
                    j = self.rx.recv() => match j {
                        Some(j) => queues[j.prio as usize].push_back(j),
                        None => return,
                    },
                    r = self.io.read(&mut buf) => match r {
                        Ok(0) | Err(_) => return,
                        Ok(n) => self.record(Direction::Rx, &buf[..n], Outcome::Resync),
                    },
                }
                continue;
            };
            // Il tempo di attesa della pausa conta per la scadenza: un comando non parte mai «in ritardo».
            sleep_until(last_frame + self.cfg.gap).await;
            if Instant::now() > job.deadline {
                let _ = job.reply.send(Err(BusError::Expired));
                continue;
            }
            let result = self.exchange(&job.req).await;
            last_frame = Instant::now();
            let closed = result == Err(BusError::Closed);
            let _ = job.reply.send(result);
            if closed {
                return;
            }
        }
    }

    async fn exchange(&mut self, req: &Request) -> Result<Response, BusError> {
        let frame = req.encode();
        self.reader.clear();
        self.io
            .write_all(&frame)
            .await
            .map_err(|_| BusError::Closed)?;
        self.io.flush().await.map_err(|_| BusError::Closed)?;
        self.record(Direction::Tx, &frame, Outcome::Ok);
        let limit = Instant::now() + self.cfg.response_timeout;
        let mut buf = [0u8; 256];
        loop {
            let n = match timeout_at(limit, self.io.read(&mut buf)).await {
                Err(_) => {
                    self.reader.clear();
                    self.record(Direction::Rx, &[], Outcome::Timeout);
                    self.silent_run += 1;
                    if self.silent_run >= self.cfg.silent_after {
                        self.set_state(LinkState::Silent);
                    }
                    return Err(BusError::Timeout);
                }
                Ok(Ok(0) | Err(_)) => return Err(BusError::Closed),
                Ok(Ok(n)) => n,
            };
            let raw = &buf[..n];
            for ev in self.reader.push(raw) {
                match ev {
                    Event::Discarded(_) => self.record(Direction::Rx, raw, Outcome::Resync),
                    Event::BadChecksum { .. } => self.record(Direction::Rx, raw, Outcome::Checksum),
                    Event::Frame(resp) if is_answer(req, &resp) => {
                        self.record(Direction::Rx, raw, Outcome::Ok);
                        self.silent_run = 0;
                        self.set_state(LinkState::Online);
                        return Ok(resp);
                    }
                    Event::Frame(_) => self.record(Direction::Rx, raw, Outcome::Resync),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
