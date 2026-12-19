//! Stato condiviso del collegamento: connessione corrente, stato (`offline`/`online`/`silent`), eventi, contatori
//! e identità del dispositivo (ARCHITETTURA §2).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use ampinvt::decode::Settings;
use tokio::sync::{broadcast, watch};
use tokio::task::AbortHandle;
use tokio::time::Instant;

use super::bus::{BusHandle, LinkState};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Offline,
    Online,
    Silent,
}

impl From<LinkState> for Status {
    fn from(s: LinkState) -> Self {
        match s {
            LinkState::Online => Self::Online,
            LinkState::Silent => Self::Silent,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkEvent {
    Connected,
    /// La vecchia connessione era muta: ha preso il suo posto la nuova.
    Replaced,
    /// Una connessione registrata mentre la vecchia rispondeva: chiusa.
    Intruder,
    /// Registrazione mancante o sbagliata.
    Rejected,
    /// Il dispositivo non sembra lo stesso: automazioni e comandi sospesi finché un admin non conferma.
    Identity(String),
    /// Impostazioni diverse dall'ultima istantanea (tastierino?): informativo.
    SettingsChanged,
    Disconnected,
}

impl LinkEvent {
    /// Nome dell'evento per i trigger `event` delle regole e degli script: unica mappa evento → nome.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Connected => "link.connected",
            Self::Replaced => "link.replaced",
            Self::Intruder => "link.intruder",
            Self::Rejected => "link.rejected",
            Self::Identity(_) => "link.identity",
            Self::SettingsChanged => "settings.external",
            Self::Disconnected => "link.disconnected",
        }
    }
}

#[derive(Default)]
struct Snapshot {
    settings: Option<Settings>,
    total: Option<(u32, Instant)>,
}

/// Massima potenza plausibile in ingresso alla batteria: 60 A × 15 V.
const MAX_WATTS: u64 = 900;

pub struct Link {
    current: Mutex<Option<(u64, BusHandle, AbortHandle)>>,
    status: watch::Sender<Status>,
    events: broadcast::Sender<LinkEvent>,
    next_id: AtomicU64,
    pub rejected: AtomicU64,
    pub intruders: AtomicU64,
    /// Connessioni ammesse per tipo (cumulative) e tipo di quella corrente.
    pub conns_tls: AtomicU64,
    pub conns_plain: AtomicU64,
    current_tls: AtomicBool,
    identity_ok: AtomicBool,
    snapshot: Mutex<Snapshot>,
}

impl Default for Link {
    fn default() -> Self {
        Self::new()
    }
}

impl Link {
    pub fn new() -> Self {
        Self {
            current: Mutex::default(),
            status: watch::channel(Status::Offline).0,
            events: broadcast::channel(64).0,
            next_id: AtomicU64::new(1),
            rejected: AtomicU64::new(0),
            intruders: AtomicU64::new(0),
            conns_tls: AtomicU64::new(0),
            conns_plain: AtomicU64::new(0),
            current_tls: AtomicBool::new(false),
            identity_ok: AtomicBool::new(true),
            snapshot: Mutex::default(),
        }
    }

    pub fn bus(&self) -> Option<BusHandle> {
        self.current
            .lock()
            .expect("stato avvelenato")
            .as_ref()
            .map(|(_, b, _)| b.clone())
    }

    pub fn status(&self) -> Status {
        *self.status.borrow()
    }

    pub fn watch_status(&self) -> watch::Receiver<Status> {
        self.status.subscribe()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<LinkEvent> {
        self.events.subscribe()
    }

    pub fn emit(&self, e: LinkEvent) {
        let _ = self.events.send(e);
    }

    pub fn count(&self, c: &AtomicU64) {
        c.fetch_add(1, Ordering::Relaxed);
    }

    /// Registra il tipo della connessione `id` (ammessa e installata).
    pub(super) fn set_tls(&self, tls: bool) {
        self.current_tls.store(tls, Ordering::Relaxed);
        self.count(if tls {
            &self.conns_tls
        } else {
            &self.conns_plain
        });
    }

    /// La connessione corrente è cifrata (falso se non ce n'è).
    pub fn is_tls(&self) -> bool {
        self.current_tls.load(Ordering::Relaxed) && self.bus().is_some()
    }

    pub fn identity_ok(&self) -> bool {
        self.identity_ok.load(Ordering::Relaxed)
    }

    /// Un admin conferma il dispositivo: l'istantanea riparte dai valori correnti al prossimo controllo.
    pub fn confirm_identity(&self) {
        *self.snapshot.lock().expect("stato avvelenato") = Snapshot::default();
        self.identity_ok.store(true, Ordering::Relaxed);
    }

    /// Il poller aggiorna l'ultimo contatore totale visto (continuità fra connessioni).
    pub fn observe_total(&self, wh: u32) {
        self.snapshot.lock().expect("stato avvelenato").total = Some((wh, Instant::now()));
    }

    /// Installa la connessione nuova; la vecchia, se c'è, viene chiusa (il suo attore abortito rilascia il socket).
    pub(super) fn install(&self, bus: BusHandle, task: AbortHandle) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let old = self
            .current
            .lock()
            .expect("stato avvelenato")
            .replace((id, bus, task));
        if let Some((_, _, t)) = old {
            t.abort();
        }
        id
    }

    /// Prove: un bus già pronto, collegamento `online`.
    #[cfg(test)]
    pub(crate) fn install_online_for_test(&self, bus: BusHandle) {
        let id = self.install(
            bus,
            tokio::spawn(std::future::pending::<()>()).abort_handle(),
        );
        self.set_status_if_current(id, Status::Online);
    }

    /// Prove: come dopo un evento `link.identity`.
    #[cfg(test)]
    pub(crate) fn suspend_identity_for_test(&self) {
        self.identity_ok.store(false, Ordering::Relaxed);
    }

    pub(super) fn current_id(&self) -> Option<u64> {
        self.current
            .lock()
            .expect("stato avvelenato")
            .as_ref()
            .map(|(i, _, _)| *i)
    }

    pub(super) fn set_status_if_current(&self, id: u64, s: Status) {
        if self.current_id() == Some(id) {
            self.status.send_replace(s);
        }
    }

    /// Fine della connessione `id`: se era la corrente il collegamento torna `Offline`.
    pub(super) fn remove(&self, id: u64) {
        let mut cur = self.current.lock().expect("stato avvelenato");
        if cur.as_ref().map(|(i, _, _)| *i) == Some(id) {
            *cur = None;
            drop(cur);
            self.status.send_replace(Status::Offline);
            self.emit(LinkEvent::Disconnected);
        }
    }

    /// Confronta il dispositivo con l'ultima istantanea; `Err(motivo)` se non sembra lo stesso.
    pub(super) fn check_identity(
        &self,
        s: &Settings,
        total_wh: u32,
        now: Instant,
    ) -> Result<(), String> {
        let mut snap = self.snapshot.lock().expect("stato avvelenato");
        let mut verdict = Ok(());
        if let Some(old) = &snap.settings {
            if (old.model_code, old.hw_max_ca, old.nominal_cv)
                != (s.model_code, s.hw_max_ca, s.nominal_cv)
            {
                verdict =
                    Err("codice modello, corrente massima o tensione nominale cambiati".into());
            } else if old != s {
                self.emit(LinkEvent::SettingsChanged);
            }
        }
        if let Some((old, at)) = snap.total {
            let hours = (now - at).as_secs_f64() / 3600.0;
            let max = u64::from(old) + (MAX_WATTS as f64 * (hours + 1.0)) as u64;
            if total_wh < old {
                verdict = Err(format!(
                    "il totale dell'energia è sceso da {old} a {total_wh} Wh"
                ));
            } else if u64::from(total_wh) > max {
                verdict = Err(format!(
                    "il totale dell'energia è salito da {old} a {total_wh} Wh, oltre il plausibile"
                ));
            }
        }
        if verdict.is_ok() {
            snap.settings = Some(*s);
            snap.total = Some((total_wh, now));
        } else {
            self.identity_ok.store(false, Ordering::Relaxed);
        }
        verdict
    }
}
