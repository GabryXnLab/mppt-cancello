//! Preferenze per canale (be-79): acceso/spento, priorità minima e attesa minima fra due invii. Stanno nel `kv`
//! dell'archivio (le imposta un admin da `PUT /notify/channels`); i segreti e gli indirizzi restano nella configurazione.

use std::collections::BTreeMap;

use super::Priority;

pub const KV_KEY: &str = "notify.channels";

/// I canali che `deliver` sa servire.
pub const CHANNELS: [&str; 2] = ["ntfy", "telegram"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct ChannelPrefs {
    pub enabled: bool,
    /// Sotto questa priorità il canale non riceve nulla.
    pub min_priority: Priority,
    /// Secondi minimi fra due invii sullo stesso canale (0 = nessuna attesa).
    pub min_gap_s: i64,
}

impl Default for ChannelPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            min_priority: Priority::Low,
            min_gap_s: 0,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Prefs(pub BTreeMap<String, ChannelPrefs>);

impl Prefs {
    pub fn get(&self, channel: &str) -> ChannelPrefs {
        self.0.get(channel).copied().unwrap_or_default()
    }
}
