//! Notifiche (ARCHITETTURA §9): canali ntfy e Telegram, priorità, deduplica per chiave, attesa minima, avviso di
//! rientro e limitatore di ripetizioni. Gli episodi stanno in `alerts`. I segreti non finiscono mai in un log o in
//! un errore: ogni stringa d'errore passa da `redact`. Ogni apertura, ripetizione inviata, rientro e conferma di un
//! episodio esce anche come evento `alert` dello stream (be-78).

mod config;
mod ntfy;
pub mod prefs;
mod telegram;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub use config::NotifyConfig;
pub use prefs::{ChannelPrefs, Prefs};

use serde_json::{json, Value};

use crate::events::Hub;
use crate::poll::{unix_now, SharedStore};
use crate::store::AlertRow;

/// Un episodio come lo vedono `GET /alerts`, `alerts` di `/state` e l'evento `alert`.
pub fn alert_json(a: &AlertRow) -> Value {
    json!({"id": a.id, "key": a.key, "state": a.state, "priority": a.priority, "title": a.title,
        "body": a.body, "opened_at": a.opened_at, "last_sent": a.last_sent, "resolved_at": a.resolved_at,
        "repeats": a.repeats, "suppressed": a.suppressed, "acked_at": a.acked_at, "acked_by": a.acked_by})
}

#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Default,
    serde::Serialize,
    serde::Deserialize,
    utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    #[default]
    Default,
    High,
    Urgent,
}

impl Priority {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Default => "default",
            Self::High => "high",
            Self::Urgent => "urgent",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Notice {
    /// Chiave di deduplica: un solo episodio aperto per chiave.
    pub key: String,
    pub priority: Priority,
    pub title: String,
    pub body: String,
}

/// Esito della consegna su un canale; `error` è già oscurato.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delivery {
    pub channel: &'static str,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Inviato (nuovo episodio o ripetizione dopo l'attesa minima).
    Sent(Vec<Delivery>),
    /// Stessa chiave già inviata da meno dell'attesa minima.
    Deduped,
    /// Oltre il limite di ripetizioni: si tace fino al rientro.
    Silenced,
    /// Avviso di rientro inviato.
    Resolved(Vec<Delivery>),
    /// `resolve` su una chiave senza episodio aperto.
    NotOpen,
}

pub struct Notifier {
    store: SharedStore,
    cfg: NotifyConfig,
    agent: ureq::Agent,
    /// Ultimo invio riuscito a partire per canale (per l'attesa minima delle preferenze).
    last_sent: Mutex<HashMap<&'static str, i64>>,
    /// Stream su cui escono gli eventi `alert`; senza `with_events` è un anello che nessuno legge.
    events: Hub,
}

impl Notifier {
    /// Fallisce se la configurazione dei canali è incompleta (messaggio senza segreti).
    pub fn new(store: SharedStore, cfg: NotifyConfig) -> Result<Self, String> {
        cfg.validate()?;
        // Come in `auth::jwks`: il fornitore di rustls si installa una volta per processo (serve a Telegram, https).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(10)))
            .build()
            .new_agent();
        Ok(Self {
            store,
            cfg,
            agent,
            last_sent: Mutex::default(),
            events: Hub::new(),
        })
    }

    /// Pubblica gli eventi `alert` sull'anello del servizio.
    pub fn with_events(mut self, hub: Hub) -> Self {
        self.events = hub;
        self
    }

    /// Evento `alert` con lo stato dell'episodio dopo la modifica (`kind`: open, repeat, resolve, ack).
    fn publish(&self, s: &crate::store::Store, kind: &str, id: i64) -> Result<(), String> {
        if let Some(a) = s.alert(id).map_err(|e| e.to_string())? {
            self.events
                .publish("alert", &json!({"kind": kind, "alert": alert_json(&a)}));
        }
        Ok(())
    }

    /// Presa visione di un episodio (`POST /alerts/{id}/ack`). Idempotente: una seconda conferma non cambia
    /// attore né istante e non pubblica. `None` se l'episodio non esiste.
    pub fn ack(&self, id: i64, actor: &str, now: i64) -> Result<Option<AlertRow>, String> {
        let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
        if s.alert_ack(id, actor, now).map_err(|e| e.to_string())? {
            self.publish(&s, "ack", id)?;
        }
        s.alert(id).map_err(|e| e.to_string())
    }

    pub fn channels(&self) -> Vec<&'static str> {
        let mut v = vec![];
        if self.cfg.ntfy_configured() {
            v.push("ntfy");
        }
        if self.cfg.telegram_configured() {
            v.push("telegram");
        }
        v
    }

    /// Preferenze per canale (`GET /notify/channels`); assenti = tutto acceso, nessun filtro.
    pub fn prefs(&self) -> Result<Prefs, String> {
        let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
        match s.kv_get(prefs::KV_KEY).map_err(|e| e.to_string())? {
            Some(v) => serde_json::from_str(&v).map_err(|e| format!("preferenze illeggibili: {e}")),
            None => Ok(Prefs::default()),
        }
    }

    pub fn set_prefs(&self, p: &Prefs) -> Result<(), String> {
        let v = serde_json::to_string(p).map_err(|e| e.to_string())?;
        let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
        s.kv_set(prefs::KV_KEY, &v).map_err(|e| e.to_string())
    }

    /// Invia (o trattiene) un avviso. Bloccante: da un contesto asincrono usare `spawn_blocking`.
    pub fn send(&self, n: &Notice) -> Result<Outcome, String> {
        self.send_at(n, unix_now())
    }

    pub fn send_at(&self, n: &Notice, now: i64) -> Result<Outcome, String> {
        let max = self.cfg.max_repeats.max(1);
        let sending = {
            let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
            match s.open_alert(&n.key).map_err(|e| e.to_string())? {
                None => {
                    let id = s
                        .alert_open_new(&n.key, n.priority.as_str(), &n.title, &n.body, now)
                        .map_err(|e| e.to_string())?;
                    self.publish(&s, "open", id)?;
                    1
                }
                Some(a) if now - a.last_sent < self.cfg.min_wait_s => {
                    s.alert_suppressed(a.id).map_err(|e| e.to_string())?;
                    return Ok(Outcome::Deduped);
                }
                Some(a) if a.repeats >= max => {
                    s.alert_suppressed(a.id).map_err(|e| e.to_string())?;
                    return Ok(Outcome::Silenced);
                }
                Some(a) => {
                    s.alert_repeated(a.id, &n.body, now)
                        .map_err(|e| e.to_string())?;
                    self.publish(&s, "repeat", a.id)?;
                    a.repeats + 1
                }
            }
        };
        let mut out = n.clone();
        if sending >= max {
            out.body = format!(
                "{}\n(Avviso {sending} di {max}: non ne arrivano altri finché non rientra.)",
                n.body
            );
        }
        Ok(Outcome::Sent(self.deliver(&out, now, true)))
    }

    /// La causa è rientrata: chiude l'episodio e manda l'avviso di rientro (mai trattenuto).
    pub fn resolve(&self, key: &str) -> Result<Outcome, String> {
        self.resolve_at(key, unix_now())
    }

    pub fn resolve_at(&self, key: &str, now: i64) -> Result<Outcome, String> {
        let a = {
            let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
            let Some(a) = s.open_alert(key).map_err(|e| e.to_string())? else {
                return Ok(Outcome::NotOpen);
            };
            s.alert_resolve(a.id, now).map_err(|e| e.to_string())?;
            self.publish(&s, "resolve", a.id)?;
            a
        };
        let silent = if a.suppressed > 0 {
            format!(" ({} ripetizioni trattenute)", a.suppressed)
        } else {
            String::new()
        };
        Ok(Outcome::Resolved(self.deliver(
            &Notice {
                key: a.key,
                priority: Priority::Default,
                title: format!("Rientrato: {}", a.title),
                body: format!("L'avviso è rientrato{silent}."),
            },
            now,
            true,
        )))
    }

    /// Chiude un episodio senza avviso di rientro (il chiamante ne apre subito uno nuovo). `false` se non era aperto.
    pub fn close_quiet(&self, key: &str, now: i64) -> Result<bool, String> {
        let s = self.store.lock().map_err(|_| "archivio avvelenato")?;
        let Some(a) = s.open_alert(key).map_err(|e| e.to_string())? else {
            return Ok(false);
        };
        s.alert_resolve(a.id, now).map_err(|e| e.to_string())?;
        self.publish(&s, "resolve", a.id)?;
        Ok(true)
    }

    /// Prova dei canali (`POST /notify/test`): fuori da deduplica e limitatore, non lascia episodi.
    pub fn test(&self) -> Vec<Delivery> {
        self.deliver(
            &Notice {
                key: "test".into(),
                priority: Priority::Default,
                title: "Prova notifiche mppt-cancello".into(),
                body: "Se leggi questo, il canale funziona.".into(),
            },
            unix_now(),
            false,
        )
    }

    /// Consegna ai canali configurati. Con `filter` rispetta le preferenze (spento, priorità minima, attesa minima);
    /// la prova dei canali le ignora, perché serve proprio a provare un canale spento.
    fn deliver(&self, n: &Notice, now: i64, filter: bool) -> Vec<Delivery> {
        // Preferenze illeggibili: si invia comunque, un avviso perso costa più di un filtro ignorato.
        let prefs = if filter {
            self.prefs().unwrap_or_default()
        } else {
            Prefs::default()
        };
        let mut out = vec![];
        for (name, configured) in [
            ("ntfy", self.cfg.ntfy_configured()),
            ("telegram", self.cfg.telegram_configured()),
        ] {
            if !configured || (filter && !self.admits(name, &prefs.get(name), n, now)) {
                continue;
            }
            let r = match name {
                "ntfy" => ntfy::send(&self.agent, &self.cfg, n),
                _ => telegram::send(&self.agent, &self.cfg, n),
            };
            out.push(self.record(name, r));
        }
        out
    }

    /// Il canale accetta l'avviso? Se sì, ne segna l'istante per l'attesa minima.
    fn admits(&self, channel: &'static str, p: &ChannelPrefs, n: &Notice, now: i64) -> bool {
        if !p.enabled || n.priority < p.min_priority {
            return false;
        }
        let mut last = self.last_sent.lock().expect("stato avvelenato");
        if p.min_gap_s > 0 && last.get(channel).is_some_and(|t| now - t < p.min_gap_s) {
            return false;
        }
        last.insert(channel, now);
        true
    }

    fn record(&self, channel: &'static str, r: Result<(), String>) -> Delivery {
        let error = r.err().map(|e| self.cfg.redact(&e));
        if let Some(e) = &error {
            eprintln!("notifica {channel} non consegnata: {e}");
        }
        Delivery { channel, error }
    }
}
