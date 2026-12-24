//! Turno sul regolatore, comune ad API, automazioni e macro: le guardie (bilanci, intervallo del carico) leggono il
//! registro, quindi controllo ed esecuzione di uno non si mescolano con quelli di un altro. Le macro lo prendono a
//! ogni passo, non per tutta la durata (le attese arrivano a 10 minuti). Il ritorno delle azioni a tempo non lo
//! aspetta: rimette lo stato sicuro.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use tokio::sync::OwnedMutexGuard;

#[derive(Default)]
pub struct Gate {
    turn: Arc<tokio::sync::Mutex<()>>,
    /// Macro in corso (una alla volta per id: il bus è uno solo).
    running: Mutex<HashSet<String>>,
}

impl Gate {
    /// Aspetta il proprio turno; cade con la guardia.
    pub async fn turn(&self) -> OwnedMutexGuard<()> {
        self.turn.clone().lock_owned().await
    }

    /// Segna la macro `id` in corso; `None` se lo è già. Il segno cade quando la guardia esce di scena.
    pub fn begin_macro(self: &Arc<Self>, id: &str) -> Option<RunGuard> {
        self.running
            .lock()
            .expect("macro avvelenate")
            .insert(id.to_owned())
            .then(|| RunGuard {
                gate: self.clone(),
                id: id.to_owned(),
            })
    }
}

/// Una macro in corso (`Gate::begin_macro`).
pub struct RunGuard {
    gate: Arc<Gate>,
    id: String,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        if let Ok(mut r) = self.gate.running.lock() {
            r.remove(&self.id);
        }
    }
}
