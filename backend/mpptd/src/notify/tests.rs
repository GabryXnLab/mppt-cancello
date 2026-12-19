use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::*;
use crate::store::Store;

const TG_TOKEN: &str = "123456:SEGRETO-TELEGRAM";
const NTFY_TOKEN: &str = "tk_segretissimo";

#[derive(Debug, Clone)]
struct Req {
    path: String,
    auth: Option<String>,
    body: Value,
}

/// Ricevitore HTTP finto su una porta effimera: registra le richieste e risponde `status`.
fn receiver(status: u16) -> (String, Arc<Mutex<Vec<Req>>>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { break };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 2048];
            let (head_end, len) = loop {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break (0, 0);
                }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    let len = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length: "))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    break (i + 4, len);
                }
            };
            while buf.len() < head_end + len {
                let n = s.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end.saturating_sub(4)]).to_string();
            let path = head
                .lines()
                .next()
                .and_then(|l| l.split(' ').nth(1))
                .unwrap_or("")
                .to_owned();
            let auth = head.lines().find_map(|l| {
                l.to_lowercase()
                    .starts_with("authorization: ")
                    .then(|| l[15..].to_owned())
            });
            let body = serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
            log.lock().unwrap().push(Req { path, auth, body });
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            );
        }
    });
    (base, seen)
}

fn notifier(ntfy: &str, tg: &str, min_wait: i64, max: i64) -> Notifier {
    let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let cfg = NotifyConfig {
        ntfy_url: Some(ntfy.into()),
        ntfy_topic: Some("cancello".into()),
        ntfy_token: Some(NTFY_TOKEN.into()),
        telegram_api: tg.into(),
        telegram_chat: Some("-100500".into()),
        telegram_thread: Some(7),
        telegram_token: Some(TG_TOKEN.into()),
        min_wait_s: min_wait,
        max_repeats: max,
    };
    Notifier::new(store, cfg).unwrap()
}

fn notice(key: &str, p: Priority) -> Notice {
    Notice {
        key: key.into(),
        priority: p,
        title: "Batteria bassa".into(),
        body: "11,8 V".into(),
    }
}

fn all_ok(o: &Outcome) -> bool {
    matches!(o, Outcome::Sent(d) | Outcome::Resolved(d) if d.iter().all(|x| x.error.is_none()))
}

#[test]
fn notify_sends_ntfy_and_telegram_with_priority() {
    let ((nb, nseen), (tb, tseen)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 60, 3);
    let o = n.send_at(&notice("batt", Priority::Urgent), 1000).unwrap();
    assert!(all_ok(&o));
    let (a, b) = (nseen.lock().unwrap(), tseen.lock().unwrap());
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].body["topic"], "cancello");
    assert_eq!(a[0].body["priority"], 5);
    assert_eq!(a[0].body["title"], "Batteria bassa");
    assert_eq!(a[0].auth.as_deref(), Some("Bearer tk_segretissimo"));
    assert_eq!(b.len(), 1);
    assert_eq!(b[0].path, format!("/bot{TG_TOKEN}/sendMessage"));
    assert_eq!(b[0].body["chat_id"], "-100500");
    assert_eq!(b[0].body["message_thread_id"], 7);
    assert_eq!(b[0].body["disable_notification"], false);
    assert!(b[0].body["text"].as_str().unwrap().starts_with("URGENTE: "));
    drop((a, b));
    n.send_at(&notice("altro", Priority::Low), 1000).unwrap();
    assert_eq!(nseen.lock().unwrap()[1].body["priority"], 2);
    assert_eq!(tseen.lock().unwrap()[1].body["disable_notification"], true);
}

#[test]
fn notify_dedupes_within_min_wait_and_repeats_after() {
    let ((nb, nseen), (tb, _)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 60, 5);
    assert!(all_ok(
        &n.send_at(&notice("k", Priority::High), 1000).unwrap()
    ));
    assert_eq!(
        n.send_at(&notice("k", Priority::High), 1030).unwrap(),
        Outcome::Deduped
    );
    assert_eq!(nseen.lock().unwrap().len(), 1);
    // Altra chiave: indipendente.
    assert!(all_ok(
        &n.send_at(&notice("j", Priority::High), 1030).unwrap()
    ));
    // Dopo l'attesa minima si ripete.
    assert!(all_ok(
        &n.send_at(&notice("k", Priority::High), 1061).unwrap()
    ));
    assert_eq!(nseen.lock().unwrap().len(), 3);
    let rows = n.store.lock().unwrap().alerts(10).unwrap();
    let k = rows.iter().find(|a| a.key == "k").unwrap();
    assert_eq!((k.repeats, k.suppressed, k.state.as_str()), (2, 1, "open"));
}

#[test]
fn notify_resolve_sends_return_notice_and_reopens_clean() {
    let ((nb, nseen), (tb, tseen)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 60, 3);
    assert_eq!(n.resolve_at("k", 900).unwrap(), Outcome::NotOpen);
    n.send_at(&notice("k", Priority::High), 1000).unwrap();
    n.send_at(&notice("k", Priority::High), 1010).unwrap();
    assert!(all_ok(&n.resolve_at("k", 1100).unwrap()));
    let last = nseen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.body["title"], "Rientrato: Batteria bassa");
    assert!(last.body["message"]
        .as_str()
        .unwrap()
        .contains("1 ripetizioni trattenute"));
    assert_eq!(tseen.lock().unwrap().len(), 2);
    let rows = n.store.lock().unwrap().alerts(10).unwrap();
    assert_eq!(
        (rows[0].state.as_str(), rows[0].resolved_at),
        ("resolved", Some(1100))
    );
    // Un nuovo episodio parte subito, senza attesa.
    assert!(all_ok(
        &n.send_at(&notice("k", Priority::High), 1101).unwrap()
    ));
    let rows = n.store.lock().unwrap().alerts(10).unwrap();
    assert_eq!((rows[0].state.as_str(), rows[0].repeats), ("open", 1));
}

#[test]
fn notify_limiter_goes_silent_and_says_so() {
    let ((nb, nseen), (tb, _)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 10, 2);
    assert!(all_ok(
        &n.send_at(&notice("k", Priority::High), 1000).unwrap()
    ));
    assert!(all_ok(
        &n.send_at(&notice("k", Priority::High), 1020).unwrap()
    ));
    assert_eq!(
        n.send_at(&notice("k", Priority::High), 1040).unwrap(),
        Outcome::Silenced
    );
    assert_eq!(
        n.send_at(&notice("k", Priority::High), 9999).unwrap(),
        Outcome::Silenced
    );
    let seen = nseen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert!(!seen[0].body["message"]
        .as_str()
        .unwrap()
        .contains("non ne arrivano"));
    assert!(seen[1].body["message"]
        .as_str()
        .unwrap()
        .contains("non ne arrivano altri"));
    drop(seen);
    let rows = n.store.lock().unwrap().alerts(10).unwrap();
    assert_eq!((rows[0].repeats, rows[0].suppressed), (2, 2));
}

#[test]
fn notify_never_leaks_tokens_in_errors_or_debug() {
    // Telegram: porta chiusa (l'errore di ureq contiene l'URL col token) e ntfy: 500.
    let closed = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", l.local_addr().unwrap())
    };
    let (nb, _) = receiver(500);
    let n = notifier(&nb, &closed, 60, 3);
    let Outcome::Sent(d) = n.send_at(&notice("k", Priority::High), 1000).unwrap() else {
        panic!("atteso Sent");
    };
    assert_eq!(d.len(), 2);
    for x in &d {
        let e = x.error.as_deref().expect("la consegna doveva fallire");
        assert!(!e.contains(TG_TOKEN) && !e.contains(NTFY_TOKEN), "{e}");
        assert!(!e.is_empty());
    }
    // Se un errore portasse l'URL (cosa che ureq oggi non fa), `redact` toglie i segreti.
    let r = n.cfg.redact(&format!(
        "io: http://x/bot{TG_TOKEN}/sendMessage {NTFY_TOKEN}"
    ));
    assert_eq!(r, "io: http://x/bot***/sendMessage ***");
    let dbg = format!("{:?}", n.cfg);
    assert!(
        !dbg.contains(TG_TOKEN) && !dbg.contains(NTFY_TOKEN),
        "{dbg}"
    );
}

#[test]
fn notify_config_rejects_half_configured_channels() {
    let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let half = NotifyConfig {
        telegram_chat: Some("1".into()),
        ..NotifyConfig::default()
    };
    assert!(Notifier::new(store.clone(), half).is_err());
    let none = Notifier::new(store, NotifyConfig::default()).unwrap();
    assert!(none.channels().is_empty() && none.test().is_empty());
}

fn set(n: &Notifier, channel: &str, p: ChannelPrefs) {
    let mut all = n.prefs().unwrap();
    all.0.insert(channel.into(), p);
    n.set_prefs(&all).unwrap();
}

#[test]
fn notify_prefs_off_channel_gets_nothing_others_do() {
    let ((nb, nseen), (tb, tseen)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 60, 3);
    set(
        &n,
        "ntfy",
        ChannelPrefs {
            enabled: false,
            ..ChannelPrefs::default()
        },
    );
    let Outcome::Sent(d) = n.send_at(&notice("k", Priority::Urgent), 1000).unwrap() else {
        panic!("atteso Sent");
    };
    assert_eq!(d.len(), 1);
    assert_eq!(d[0].channel, "telegram");
    assert_eq!(
        (nseen.lock().unwrap().len(), tseen.lock().unwrap().len()),
        (0, 1)
    );
    // La prova dei canali ignora le preferenze.
    assert_eq!(n.test().len(), 2);
}

#[test]
fn notify_prefs_min_priority_filters_below() {
    let ((nb, nseen), (tb, tseen)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 60, 3);
    set(
        &n,
        "ntfy",
        ChannelPrefs {
            min_priority: Priority::High,
            ..ChannelPrefs::default()
        },
    );
    n.send_at(&notice("a", Priority::Default), 1000).unwrap();
    assert_eq!(
        (nseen.lock().unwrap().len(), tseen.lock().unwrap().len()),
        (0, 1)
    );
    n.send_at(&notice("b", Priority::High), 1000).unwrap();
    assert_eq!(
        (nseen.lock().unwrap().len(), tseen.lock().unwrap().len()),
        (1, 2)
    );
}

#[test]
fn notify_prefs_min_gap_between_sends_per_channel() {
    let ((nb, nseen), (tb, tseen)) = (receiver(200), receiver(200));
    let n = notifier(&nb, &tb, 1, 9);
    set(
        &n,
        "telegram",
        ChannelPrefs {
            min_gap_s: 100,
            ..ChannelPrefs::default()
        },
    );
    n.send_at(&notice("a", Priority::High), 1000).unwrap();
    n.send_at(&notice("b", Priority::High), 1050).unwrap();
    n.send_at(&notice("c", Priority::High), 1101).unwrap();
    assert_eq!(
        (nseen.lock().unwrap().len(), tseen.lock().unwrap().len()),
        (3, 2)
    );
}

/// be-78: eventi `alert` su apertura, ripetizione inviata e rientro; nessuno per le ripetizioni trattenute.
#[test]
fn alert_events_on_open_repeat_resolve_and_ack() {
    let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let hub = crate::events::Hub::new();
    let cfg = NotifyConfig {
        min_wait_s: 60,
        max_repeats: 3,
        ..Default::default()
    };
    let n = Notifier::new(store, cfg).unwrap().with_events(hub.clone());
    n.send_at(&notice("batt", Priority::High), 1000).unwrap();
    assert_eq!(
        n.send_at(&notice("batt", Priority::High), 1010).unwrap(),
        Outcome::Deduped
    );
    n.send_at(&notice("batt", Priority::High), 1100).unwrap();
    n.resolve_at("batt", 1200).unwrap();
    let id = {
        let ev = hub.since(0).events;
        let got: Vec<(String, String)> = ev
            .iter()
            .map(|e| {
                assert_eq!(e.topic, "alert");
                let v: Value = serde_json::from_str(&e.data).unwrap();
                (
                    v["kind"].as_str().unwrap().to_owned(),
                    v["alert"]["state"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        assert_eq!(
            got,
            [
                ("open", "open"),
                ("repeat", "open"),
                ("resolve", "resolved")
            ]
            .map(|(a, b)| (a.to_owned(), b.to_owned()))
        );
        let last: Value = serde_json::from_str(&ev[2].data).unwrap();
        assert_eq!(last["alert"]["repeats"], 2);
        assert_eq!(last["alert"]["resolved_at"], 1200);
        last["alert"]["id"].as_i64().unwrap()
    };
    let a = n.ack(id, "token:op", 1300).unwrap().unwrap();
    assert_eq!(
        (a.acked_at, a.acked_by.as_deref()),
        (Some(1300), Some("token:op"))
    );
    let again = n.ack(id, "user:altro", 1400).unwrap().unwrap();
    assert_eq!(again, a, "la seconda conferma non cambia nulla");
    let ev = hub.since(3).events;
    assert_eq!(ev.len(), 1, "solo la prima conferma pubblica");
    let v: Value = serde_json::from_str(&ev[0].data).unwrap();
    assert_eq!(
        (v["kind"].as_str(), v["alert"]["acked_by"].as_str()),
        (Some("ack"), Some("token:op"))
    );
    assert_eq!(n.ack(id + 1, "token:op", 1500).unwrap(), None);
}
