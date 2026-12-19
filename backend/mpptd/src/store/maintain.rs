//! Manutenzione periodica dell'archivio: rollup (`rollup_1m`, `rollup_1h`, `days`) aggiornati ogni 5 minuti, al primo
//! giro dal giorno dell'ultima riga di `days` (recupera i giorni mancanti), poi dall'ultima ora; tenuta
//! (`samples` 90 giorni, `rollup_1m` 2 anni) una volta al giorno. La pianificazione è pura (`Schedule`); il lavoro
//! prende il lock dell'archivio un passo alla volta, così il poller aspetta al più un passo.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use jiff::tz::TimeZone;

use super::{Store, StoreError};

/// Intervallo fra due giri.
pub const EVERY: Duration = Duration::from_secs(300);
/// Ogni quanto si applica la tenuta.
const RETAIN_EVERY_S: i64 = 86_400;
/// Dopo il primo giro i rollup si ricalcolano dalla mezzanotte locale di un'ora fa.
const RECENT_S: i64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rollup {
    /// Dall'ultimo giorno in `days` (o dall'inizio se è vuota).
    Missing,
    /// Dalla mezzanotte locale di questo istante.
    Since(i64),
}

/// Il lavoro di un giro.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Work {
    pub rollup: Rollup,
    pub retain: bool,
}

/// Stato della pianificazione fra un giro e l'altro.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Schedule {
    caught_up: bool,
    last_retain: Option<i64>,
}

impl Schedule {
    pub fn work(&self, now: i64) -> Work {
        Work {
            rollup: if self.caught_up {
                Rollup::Since(now - RECENT_S)
            } else {
                Rollup::Missing
            },
            retain: self.last_retain.is_none_or(|t| now - t >= RETAIN_EVERY_S),
        }
    }

    /// Esito di un giro: avanza solo ciò che è riuscito; il resto si rifà al giro dopo.
    pub fn done(&mut self, w: Work, now: i64, rollup_ok: bool, retain_ok: bool) {
        self.caught_up |= rollup_ok;
        if w.retain && retain_ok {
            self.last_retain = Some(now);
        }
    }
}

/// Esiti dei passi di un giro; `retain` è `None` se non era dovuta.
pub struct Outcome {
    pub rollup: Result<(), StoreError>,
    pub retain: Option<Result<(), StoreError>>,
}

/// Esegue `w` (bloccante): un lock per passo.
pub fn apply(store: &Mutex<Store>, tz: &TimeZone, w: Work, now: i64) -> Outcome {
    let lock = || store.lock().expect("archivio avvelenato");
    let rollup = match w.rollup {
        Rollup::Missing => lock().recompute_missing(tz, now),
        Rollup::Since(t) => lock().recompute(tz, t),
    };
    let retain = w.retain.then(|| lock().retain(now));
    Outcome { rollup, retain }
}

/// Ciclo del servizio: un errore si scrive e non ferma il ciclo.
pub async fn run(store: Arc<Mutex<Store>>, tz: TimeZone) {
    let mut plan = Schedule::default();
    loop {
        let now = crate::poll::unix_now();
        let w = plan.work(now);
        let (st, tz2) = (store.clone(), tz.clone());
        match tokio::task::spawn_blocking(move || apply(&st, &tz2, w, now)).await {
            Ok(o) => {
                if let Err(e) = &o.rollup {
                    eprintln!("rollup non aggiornati: {e}");
                }
                if let Some(Err(e)) = &o.retain {
                    eprintln!("tenuta dell'archivio non applicata: {e}");
                }
                let retain_ok = o.retain.as_ref().is_some_and(Result::is_ok);
                plan.done(w, now, o.rollup.is_ok(), retain_ok);
            }
            Err(e) => eprintln!("manutenzione dell'archivio interrotta: {e}"),
        }
        tokio::time::sleep(EVERY).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_796_731_200;

    #[test]
    fn maintain_schedule_first_missing_then_recent_and_daily_retain() {
        let mut p = Schedule::default();
        let w = p.work(T);
        assert_eq!(
            w,
            Work {
                rollup: Rollup::Missing,
                retain: true
            }
        );
        p.done(w, T, true, true);
        let w = p.work(T + 300);
        assert_eq!(
            w,
            Work {
                rollup: Rollup::Since(T + 300 - 3600),
                retain: false
            }
        );
        p.done(w, T + 300, true, false);
        assert!(!p.work(T + 86_399).retain);
        assert!(p.work(T + 86_400).retain);
    }

    #[test]
    fn maintain_schedule_errors_retry_without_moving_on() {
        let mut p = Schedule::default();
        let w = p.work(T);
        // Rollup fallito, tenuta riuscita: si ritenta il recupero, la tenuta no.
        p.done(w, T, false, true);
        let w = p.work(T + 300);
        assert_eq!(w.rollup, Rollup::Missing);
        assert!(!w.retain);
        p.done(w, T + 300, true, false);
        // Tenuta fallita il giorno dopo: `last_retain` resta, si ritenta al giro seguente.
        let w = p.work(T + 86_400);
        assert!(w.retain);
        p.done(w, T + 86_400, true, false);
        assert!(p.work(T + 86_700).retain);
    }

    #[test]
    fn maintain_apply_on_empty_store() {
        let s = Mutex::new(Store::open_in_memory().unwrap());
        let tz = TimeZone::UTC;
        for w in [
            Schedule::default().work(T),
            Work {
                rollup: Rollup::Since(T - 3600),
                retain: false,
            },
        ] {
            let o = apply(&s, &tz, w, T);
            assert!(o.rollup.is_ok());
            assert_eq!(o.retain.is_some(), w.retain);
            assert!(o.retain.is_none_or(|r| r.is_ok()));
        }
    }
}
