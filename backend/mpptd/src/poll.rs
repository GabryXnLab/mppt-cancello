//! Poller e cache (ARCHITETTURA §3): `B3` a cadenza a riposo o live, `B2` alla connessione, ogni 10 min e dopo una
//! scrittura. La cache dice sempre l'età della lettura e `stale`: i valori non si inventano.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ampinvt::decode::{decode_b2, decode_b3, Realtime, Settings};
use ampinvt::frame::{ReadKind, Request, Response};
use jiff::tz::TimeZone;
use jiff::Timestamp;
use tokio::sync::{broadcast, Notify};
use tokio::time::Instant;

use crate::derive::{phase, power_w, ClockDrift, DayEnergy, Phase};
use crate::link::bus::{BusError, BusHandle, LinkState, Priority};
use crate::store::{Sample, Store};

pub type SharedStore = Arc<Mutex<Store>>;

#[derive(Debug, Clone)]
pub struct PollConfig {
    /// Cadenza di `B3` a riposo.
    pub idle: Duration,
    /// Cadenza di `B3` con spettatori `live`.
    pub live: Duration,
    /// Per quanto il live resta attivo dopo l'ultima richiesta.
    pub live_tail: Duration,
    /// Intervallo fra due `B2`.
    pub settings_every: Duration,
    /// Tetto mensile di byte (tx+rx) oltre il quale il live torna alla cadenza a riposo.
    pub monthly_cap_bytes: Option<u64>,
    /// Scadenza di una richiesta di polling dall'accodamento.
    pub valid_for: Duration,
}

impl Default for PollConfig {
    fn default() -> Self {
        Self {
            idle: Duration::from_secs(30),
            live: Duration::from_secs(3),
            live_tail: Duration::from_secs(60),
            settings_every: Duration::from_secs(600),
            monthly_cap_bytes: None,
            valid_for: Duration::from_secs(10),
        }
    }
}

/// Cosa vede chi legge la cache.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub realtime: Option<Realtime>,
    /// Età della lettura in secondi; `None` se non ce n'è mai stata una.
    pub age_s: Option<i64>,
    /// Vecchia (oltre 3 intervalli a riposo) o collegamento non `online`.
    pub stale: bool,
    pub settings: Option<Settings>,
    pub settings_age_s: Option<i64>,
    pub power_w: Option<f64>,
    pub phase: Option<Phase>,
    pub day_energy_wh: Option<u32>,
    /// Orologio del regolatore − reale, ultima stima.
    pub clock_drift_s: Option<i64>,
    pub live_active: bool,
    pub live_capped: bool,
    pub external_changes: u64,
    pub last_error: Option<BusError>,
}

struct State {
    rt: Option<Realtime>,
    rt_at: Option<i64>,
    settings: Option<Settings>,
    settings_raw: Option<Vec<u8>>,
    settings_at: Option<i64>,
    power_w: Option<f64>,
    phase: Option<Phase>,
    day_energy_wh: Option<u32>,
    clock_drift_s: Option<i64>,
    day: DayEnergy,
    drift: ClockDrift,
    live_until: Option<Instant>,
    write_pending: bool,
    settings_due: bool,
    month: Option<(i16, i8)>,
    month_base: u64,
    external_changes: u64,
    last_error: Option<BusError>,
}

struct Inner {
    /// Cadenze e tetto cambiano a runtime dalle impostazioni di sito (be-81, `set_config`).
    cfg: Mutex<PollConfig>,
    bus: BusHandle,
    store: SharedStore,
    tz: TimeZone,
    state: Mutex<State>,
    wake: Notify,
    /// Un `()` a ogni `B3` decodificato e messo in cache.
    samples: broadcast::Sender<()>,
}

#[derive(Clone)]
pub struct Poller(Arc<Inner>);

pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

impl Poller {
    pub fn new(bus: BusHandle, store: SharedStore, cfg: PollConfig, tz: TimeZone) -> Self {
        let state = State {
            rt: None,
            rt_at: None,
            settings: None,
            settings_raw: None,
            settings_at: None,
            power_w: None,
            phase: None,
            day_energy_wh: None,
            clock_drift_s: None,
            day: DayEnergy::new(tz.clone()),
            drift: ClockDrift::new(tz.clone()),
            live_until: None,
            write_pending: false,
            settings_due: true,
            month: None,
            month_base: 0,
            external_changes: 0,
            last_error: None,
        };
        Self(Arc::new(Inner {
            cfg: Mutex::new(cfg),
            bus,
            store,
            tz,
            state: Mutex::new(state),
            wake: Notify::new(),
            samples: broadcast::channel(16).0,
        }))
    }

    fn cfg(&self) -> PollConfig {
        self.0
            .cfg
            .lock()
            .expect("config del poller avvelenata")
            .clone()
    }

    /// Nuove cadenze e tetto (impostazioni di sito): valgono dal prossimo ciclo.
    pub fn set_config(&self, cfg: PollConfig) {
        *self.0.cfg.lock().expect("config del poller avvelenata") = cfg;
        self.0.wake.notify_one();
    }

    fn st(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().expect("stato del poller avvelenato")
    }

    /// Uno spettatore ha chiesto `live=1`: il live resta attivo per `live_tail`.
    pub fn live_ping(&self) {
        let mut s = self.st();
        let was_live = s.live_until.is_some_and(|u| u > Instant::now());
        s.live_until = Some(Instant::now() + self.cfg().live_tail);
        drop(s);
        if !was_live {
            self.0.wake.notify_one();
        }
    }

    /// Notifica a ogni nuovo campione in cache (per lo stream).
    pub fn subscribe_samples(&self) -> broadcast::Receiver<()> {
        self.0.samples.subscribe()
    }

    /// Una scrittura è andata a buon fine (o è stata tentata): `B2` subito, e la differenza si chiama `post_write`.
    pub fn note_write(&self) {
        let mut s = self.st();
        s.write_pending = true;
        s.settings_due = true;
        drop(s);
        self.0.wake.notify_one();
    }

    /// Un client chiede di rileggere `B2` (`POST /settings/refresh`): la lettura parte al prossimo ciclo.
    pub fn request_settings(&self) {
        self.st().settings_due = true;
        self.0.wake.notify_one();
    }

    /// Nuova connessione: `B2` alla prossima lettura.
    pub fn on_connect(&self) {
        self.st().settings_due = true;
        self.0.wake.notify_one();
    }

    fn capped(&self, s: &State) -> bool {
        self.cfg()
            .monthly_cap_bytes
            .is_some_and(|cap| self.0.bus.bytes().total().saturating_sub(s.month_base) >= cap)
    }

    /// Intervallo fra due `B3` in questo momento.
    pub fn interval(&self) -> Duration {
        let s = self.st();
        let live = s.live_until.is_some_and(|u| u > Instant::now()) && !self.capped(&s);
        if live {
            self.cfg().live
        } else {
            self.cfg().idle
        }
    }

    pub fn snapshot(&self, now: i64) -> Snapshot {
        let s = self.st();
        let age_s = s.rt_at.map(|t| now - t);
        // Lo stato del bus resta l'ultimo visto anche dopo la chiusura: va guardata anche quella.
        let stale = self.0.bus.is_closed()
            || self.0.bus.state() != LinkState::Online
            || age_s.is_none_or(|a| a > 3 * self.cfg().idle.as_secs() as i64);
        Snapshot {
            realtime: s.rt,
            age_s,
            stale,
            settings: s.settings,
            settings_age_s: s.settings_at.map(|t| now - t),
            power_w: s.power_w,
            phase: s.phase,
            day_energy_wh: s.day_energy_wh,
            clock_drift_s: s.clock_drift_s,
            live_active: s.live_until.is_some_and(|u| u > Instant::now()),
            live_capped: self.capped(&s),
            external_changes: s.external_changes,
            last_error: s.last_error.clone(),
        }
    }

    /// Un ciclo: `B2` se dovuto, poi `B3`. `now` in secondi unix (passato, così le prove non aspettano).
    pub async fn step(&self, now: i64) {
        self.roll_month(now);
        let due = {
            let s = self.st();
            s.settings_due
                || s.settings_at
                    .is_none_or(|t| now - t >= self.cfg().settings_every.as_secs() as i64)
        };
        if due {
            self.poll_settings(now).await;
        }
        self.poll_realtime(now).await;
    }

    fn roll_month(&self, now: i64) {
        let Ok(ts) = Timestamp::from_second(now) else {
            return;
        };
        let d = self.0.tz.to_datetime(ts);
        let key = (d.year(), d.month());
        let mut s = self.st();
        if s.month != Some(key) {
            s.month = Some(key);
            s.month_base = self.0.bus.bytes().total();
        }
    }

    async fn read(&self, kind: ReadKind) -> Option<Vec<u8>> {
        let r = self
            .0
            .bus
            .request(Request::Read(kind), Priority::Poll, self.cfg().valid_for)
            .await;
        match r {
            Ok(Response::Read(k, f)) if k == kind => Some(f),
            Ok(_) => None,
            Err(e) => {
                self.st().last_error = Some(e);
                None
            }
        }
    }

    async fn poll_settings(&self, now: i64) {
        let Some(frame) = self.read(ReadKind::B2).await else {
            return;
        };
        let Ok(settings) = decode_b2(&frame) else {
            return;
        };
        let source = {
            let mut s = self.st();
            let changed = s.settings_raw.as_deref().is_some_and(|r| r != frame);
            let source = if s.write_pending {
                "post_write"
            } else if changed {
                s.external_changes += 1;
                "external"
            } else {
                "poll"
            };
            s.write_pending = false;
            s.settings_due = false;
            s.settings_at = Some(now);
            s.settings_raw = Some(frame.clone());
            s.settings = Some(settings);
            s.last_error = None;
            source
        };
        // Un errore dell'archivio non ferma il polling: la cache resta valida.
        let _ = self
            .0
            .store
            .lock()
            .expect("archivio avvelenato")
            .save_settings_snapshot(
                now,
                source,
                &frame,
                &serde_json::to_string(&settings).expect("impostazioni serializzabili"),
            );
    }

    async fn poll_realtime(&self, now: i64) {
        let Some(frame) = self.read(ReadKind::B3).await else {
            return;
        };
        let Ok(rt) = decode_b3(&frame) else {
            return;
        };
        {
            let mut s = self.st();
            s.rt = Some(rt);
            s.rt_at = Some(now);
            s.power_w = Some(power_w(&rt));
            s.phase = Some(phase(&rt));
            s.day_energy_wh = s.day.update(now, rt.total_wh);
            if let Some(d) = s.drift.observe(now, rt.today_wh) {
                s.clock_drift_s = Some(d);
            }
            s.last_error = None;
        }
        let _ = self.0.samples.send(());
        let _ = self
            .0
            .store
            .lock()
            .expect("archivio avvelenato")
            .insert_sample(&Sample {
                ts: now,
                rt,
                raw: Some(frame),
            });
    }

    /// Ciclo di vita del poller: gira finché il bus è vivo. `live_ping`, `note_write` e `on_connect` lo svegliano.
    pub async fn run(&self) {
        loop {
            self.step(unix_now()).await;
            if self.0.bus.is_closed() {
                return;
            }
            let wait = self.interval();
            tokio::select! {
                () = tokio::time::sleep(wait) => {}
                () = self.0.wake.notified() => {}
                () = self.0.bus.closed() => return,
            }
        }
    }
}

#[cfg(test)]
mod tests;
