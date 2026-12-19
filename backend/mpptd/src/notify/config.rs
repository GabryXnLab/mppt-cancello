//! Configurazione dei canali: gli indirizzi dagli argomenti, i segreti dall'ambiente (`serve.rs`); mai in `Debug`.

use std::fmt;

const TELEGRAM_API: &str = "https://api.telegram.org";

#[derive(Clone)]
pub struct NotifyConfig {
    pub ntfy_url: Option<String>,
    pub ntfy_topic: Option<String>,
    pub ntfy_token: Option<String>,
    pub telegram_api: String,
    pub telegram_chat: Option<String>,
    pub telegram_thread: Option<i64>,
    pub telegram_token: Option<String>,
    /// Attesa minima fra due avvisi con la stessa chiave.
    pub min_wait_s: i64,
    /// Avvisi per episodio, il primo compreso; oltre si tace fino al rientro.
    pub max_repeats: i64,
}

impl Default for NotifyConfig {
    fn default() -> Self {
        Self {
            ntfy_url: None,
            ntfy_topic: None,
            ntfy_token: None,
            telegram_api: TELEGRAM_API.into(),
            telegram_chat: None,
            telegram_thread: None,
            telegram_token: None,
            min_wait_s: 900,
            max_repeats: 3,
        }
    }
}

impl fmt::Debug for NotifyConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let set = |o: &Option<String>| {
            if o.is_some() {
                "<impostato>"
            } else {
                "<assente>"
            }
        };
        f.debug_struct("NotifyConfig")
            .field("ntfy_url", &self.ntfy_url)
            .field("ntfy_topic", &self.ntfy_topic)
            .field("ntfy_token", &set(&self.ntfy_token))
            .field("telegram_chat", &self.telegram_chat)
            .field("telegram_thread", &self.telegram_thread)
            .field("telegram_token", &set(&self.telegram_token))
            .field("min_wait_s", &self.min_wait_s)
            .field("max_repeats", &self.max_repeats)
            .finish_non_exhaustive()
    }
}

impl NotifyConfig {
    pub fn ntfy_configured(&self) -> bool {
        self.ntfy_url.is_some() && self.ntfy_topic.is_some()
    }

    pub fn telegram_configured(&self) -> bool {
        self.telegram_chat.is_some() && self.telegram_token.is_some()
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.ntfy_url.is_some() != self.ntfy_topic.is_some() {
            return Err("--ntfy-url e --ntfy-topic vanno insieme".into());
        }
        if self.telegram_chat.is_some() != self.telegram_token.is_some() {
            return Err("Telegram: servono --telegram-chat e MPPT_TELEGRAM_TOKEN insieme".into());
        }
        if self.min_wait_s < 0 || self.max_repeats < 1 {
            return Err("--notify-min-wait >= 0 e --notify-max-repeats >= 1".into());
        }
        Ok(())
    }

    /// Toglie i segreti da un testo (gli errori di `ureq` contengono l'URL, e quello di Telegram il token).
    pub fn redact(&self, text: &str) -> String {
        let mut t = text.to_owned();
        for s in [&self.ntfy_token, &self.telegram_token]
            .into_iter()
            .flatten()
        {
            if !s.is_empty() {
                t = t.replace(s.as_str(), "***");
            }
        }
        t
    }
}
