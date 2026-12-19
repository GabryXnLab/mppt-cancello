//! Canale ntfy: pubblicazione JSON sull'URL di base (titolo e testo UTF-8 senza passare dalle intestazioni).

use serde_json::json;

use super::config::NotifyConfig;
use super::{Notice, Priority};

fn level(p: Priority) -> u8 {
    match p {
        Priority::Low => 2,
        Priority::Default => 3,
        Priority::High => 4,
        Priority::Urgent => 5,
    }
}

pub fn send(agent: &ureq::Agent, cfg: &NotifyConfig, n: &Notice) -> Result<(), String> {
    let (Some(url), Some(topic)) = (&cfg.ntfy_url, &cfg.ntfy_topic) else {
        return Err("ntfy non configurato".into());
    };
    let body =
        json!({"topic": topic, "title": n.title, "message": n.body, "priority": level(n.priority)});
    let mut req = agent.post(url).header("Content-Type", "application/json");
    if let Some(t) = &cfg.ntfy_token {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    req.send(body.to_string().as_str())
        .map(|_| ())
        .map_err(|e| format!("ntfy: {e}"))
}
