//! Pausa delle automazioni senza scadenza (be-85): finché dura, un avviso «automazioni in pausa» ogni 24 h tramite
//! il Notifier, così una pausa dimenticata non resta muta; alla ripresa l'episodio rientra.

use super::act::{PAUSED_UNTIL, PAUSE_FOREVER};
use crate::notify::{Notice, Notifier, Priority};
use crate::poll::SharedStore;

/// Chiave `kv` dell'istante dell'ultimo avviso (0 = da mandare subito).
pub const REMINDED: &str = "automation_pause_reminded";
const KEY: &str = "automation_paused";
const REMIND_S: i64 = 86_400;

/// Da chiamare una volta al minuto. Bloccante.
pub fn tick(store: &SharedStore, n: &Notifier, now: i64) {
    let (forever, last) = {
        let s = store.lock().expect("archivio avvelenato");
        let get = |k| {
            s.kv_get(k)
                .ok()
                .flatten()
                .and_then(|v| v.parse::<i64>().ok())
        };
        (
            get(PAUSED_UNTIL) == Some(PAUSE_FOREVER),
            get(REMINDED).unwrap_or(0),
        )
    };
    let r = if forever {
        if now - last < REMIND_S {
            return;
        }
        // Un episodio nuovo a ogni avviso: il limitatore di ripetizioni non deve tacere il quarto giorno.
        n.close_quiet(KEY, now).and_then(|_| {
            n.send_at(
                &Notice {
                    key: KEY.into(),
                    priority: Priority::High,
                    title: "Automazioni in pausa".into(),
                    body: "Le automazioni sono in pausa senza scadenza: riprendile dall'app quando non serve più."
                        .into(),
                },
                now,
            )
        })
        .and_then(|_| {
            let s = store.lock().map_err(|_| "archivio avvelenato")?;
            s.kv_set(REMINDED, &now.to_string()).map_err(|e| e.to_string())
        })
    } else {
        n.resolve_at(KEY, now).map(|_| ())
    };
    if let Err(e) = r {
        eprintln!("avviso di pausa non gestito: {e}");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::store::Store;

    const T0: i64 = 1_000_000;

    #[test]
    fn avviso_ogni_24h_e_rientro_alla_ripresa() {
        let store: SharedStore = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let n = Notifier::new(store.clone(), Default::default()).unwrap();
        let set = |k: &str, v: &str| store.lock().unwrap().kv_set(k, v).unwrap();
        let opened = || store.lock().unwrap().alerts(50).unwrap();
        tick(&store, &n, T0); // non in pausa: niente
        assert!(opened().is_empty());
        set(PAUSED_UNTIL, &PAUSE_FOREVER.to_string());
        set(REMINDED, "0");
        tick(&store, &n, T0);
        assert_eq!(opened().len(), 1);
        tick(&store, &n, T0 + 3600); // prima di 24 h: niente di nuovo
        assert_eq!(opened().len(), 1);
        // oltre il limitatore di ripetizioni (3) si continua ad avvisare: un episodio nuovo per giorno
        for d in 1..=5 {
            tick(&store, &n, T0 + d * REMIND_S);
        }
        let all = opened();
        assert_eq!(all.len(), 6);
        assert_eq!(all.iter().filter(|a| a.state == "open").count(), 1);
        set(PAUSED_UNTIL, "0");
        tick(&store, &n, T0 + 6 * REMIND_S);
        assert!(store.lock().unwrap().open_alerts().unwrap().is_empty());
    }
}
