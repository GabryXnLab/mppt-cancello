//! Canale Telegram: `sendMessage` del bot nel topic del gruppo (solo scrittura).

use serde_json::{json, Map, Value};

use super::config::NotifyConfig;
use super::{Notice, Priority};

pub fn send(agent: &ureq::Agent, cfg: &NotifyConfig, n: &Notice) -> Result<(), String> {
    let (Some(chat), Some(token)) = (&cfg.telegram_chat, &cfg.telegram_token) else {
        return Err("Telegram non configurato".into());
    };
    let url = format!(
        "{}/bot{token}/sendMessage",
        cfg.telegram_api.trim_end_matches('/')
    );
    let prefix = if n.priority == Priority::Urgent {
        "URGENTE: "
    } else {
        ""
    };
    let mut body = Map::new();
    body.insert("chat_id".into(), json!(chat));
    body.insert(
        "text".into(),
        json!(format!("{prefix}{}\n{}", n.title, n.body)),
    );
    body.insert(
        "disable_notification".into(),
        json!(n.priority == Priority::Low),
    );
    if let Some(t) = cfg.telegram_thread {
        body.insert("message_thread_id".into(), json!(t));
    }
    agent
        .post(&url)
        .header("Content-Type", "application/json")
        .send(Value::Object(body).to_string().as_str())
        .map(|_| ())
        .map_err(|e| format!("telegram: {e}"))
}
