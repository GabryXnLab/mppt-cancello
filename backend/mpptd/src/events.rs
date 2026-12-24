//! Anello degli eventi dello stream (ARCHITETTURA §5): ogni evento ha un `id` crescente e resta fra gli ultimi
//! `RING` per la ripresa con `Last-Event-ID`. I produttori chiamano `Hub::publish`; `api::stream` legge.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::watch;

/// Eventi conservati per la ripresa.
pub const RING: usize = 1000;

/// Argomenti accettati da `topics=` (`heartbeat` è sempre inviato).
pub const TOPICS: [&str; 6] = ["sample", "link", "settings", "action", "alert", "rule"];

#[derive(Debug)]
pub struct Event {
    pub id: u64,
    pub topic: &'static str,
    /// JSON serializzato.
    pub data: String,
}

/// Cosa è successo dopo l'ultimo `id` visto.
pub struct Since {
    pub events: Vec<Arc<Event>>,
    /// Il client aveva un `id` che l'anello non copre più (o di un'altra vita del servizio): ha perso eventi.
    pub lost: bool,
    /// Ultimo `id` assegnato.
    pub latest: u64,
}

struct Ring {
    latest: u64,
    buf: VecDeque<Arc<Event>>,
}

struct Inner {
    ring: Mutex<Ring>,
    tx: watch::Sender<u64>,
}

#[derive(Clone)]
pub struct Hub(Arc<Inner>);

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        Self::starting_at(0)
    }

    /// Anello i cui `id` partono da `base + 1`. Il servizio passa l'ora di avvio in millisecondi: gli `id` di una vita
    /// precedente restano sotto i nuovi, e chi riprende con uno di quelli riceve `resync`.
    pub fn starting_at(base: u64) -> Self {
        Self(Arc::new(Inner {
            ring: Mutex::new(Ring {
                latest: base,
                buf: VecDeque::with_capacity(RING),
            }),
            tx: watch::channel(base).0,
        }))
    }

    /// Pubblica un evento su `topic` (uno di `TOPICS`) e ne restituisce l'`id`.
    pub fn publish(&self, topic: &'static str, data: &Value) -> u64 {
        debug_assert!(TOPICS.contains(&topic), "argomento sconosciuto: {topic}");
        let mut r = self.0.ring.lock().expect("anello avvelenato");
        r.latest += 1;
        let id = r.latest;
        if r.buf.len() == RING {
            r.buf.pop_front();
        }
        r.buf.push_back(Arc::new(Event {
            id,
            topic,
            data: data.to_string(),
        }));
        drop(r);
        self.0.tx.send_replace(id);
        id
    }

    /// Eventi con `id` > `last`, in ordine.
    pub fn since(&self, last: u64) -> Since {
        let r = self.0.ring.lock().expect("anello avvelenato");
        let first = r.buf.front().map_or(r.latest + 1, |e| e.id);
        Since {
            lost: last > r.latest || (last + 1 < first && r.latest > last),
            events: r.buf.iter().filter(|e| e.id > last).cloned().collect(),
            latest: r.latest,
        }
    }

    pub fn latest(&self) -> u64 {
        self.0.ring.lock().expect("anello avvelenato").latest
    }

    /// Cambia a ogni evento pubblicato (valore = ultimo `id`).
    pub fn watch(&self) -> watch::Receiver<u64> {
        self.0.tx.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn ids_crescenti_e_ripresa() {
        let h = Hub::new();
        assert_eq!(h.publish("sample", &json!({"a": 1})), 1);
        assert_eq!(h.publish("link", &json!({})), 2);
        let s = h.since(1);
        assert!(!s.lost);
        assert_eq!(s.events.len(), 1);
        assert_eq!(s.events[0].id, 2);
        assert_eq!(s.events[0].topic, "link");
        assert!(h.since(2).events.is_empty());
    }

    #[test]
    fn anello_di_mille_e_perdita_dichiarata() {
        let h = Hub::new();
        for _ in 0..RING + 5 {
            h.publish("sample", &json!(0));
        }
        let s = h.since(3);
        assert!(s.lost, "gli id 4..5 sono usciti dall'anello");
        assert_eq!(s.events.len(), RING);
        assert_eq!(s.events[0].id, 6);
        let s = h.since(5);
        assert!(!s.lost, "da 6 in poi l'anello è completo");
        assert_eq!(s.events.len(), RING);
    }

    #[test]
    fn id_di_un_altra_vita_e_perdita() {
        let h = Hub::new();
        h.publish("sample", &json!(0));
        let s = h.since(50);
        assert!(s.lost);
        assert!(s.events.is_empty());
    }

    #[test]
    fn id_piu_basso_di_un_altra_vita_e_perdita() {
        let old = Hub::starting_at(1_000);
        let mut seen = 0;
        for _ in 0..5 {
            seen = old.publish("sample", &json!(0));
        }
        let new = Hub::starting_at(2_000);
        assert!(
            new.since(seen).lost,
            "ancora nessun evento nella vita nuova"
        );
        for _ in 0..40 {
            new.publish("sample", &json!(0));
        }
        assert!(new.since(seen).lost);
        assert!(!new.since(2_000).lost, "tutto il nuovo è nell'anello");
        assert_eq!(new.since(2_000).events.len(), 40);
    }
}
