use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::*;

const T: Timing = Timing {
    heartbeat: Duration::from_secs(15),
    live_ping: Duration::from_secs(10),
};

fn no_ping() -> Option<fn()> {
    None
}

fn start(
    hub: &Hub,
    topics: &[&'static str],
    last: u64,
) -> mpsc::Receiver<Result<Event, Infallible>> {
    let (tx, rx) = mpsc::channel(64);
    tokio::spawn(pump(hub.clone(), tx, topics.to_vec(), last, no_ping(), T));
    rx
}

async fn text(rx: &mut mpsc::Receiver<Result<Event, Infallible>>) -> String {
    // `Event` non espone i campi: la serializzazione SSE passa da un Sse su un solo evento.
    use axum::body::to_bytes;
    let e = rx.recv().await.expect("evento").unwrap();
    let (tx, r2) = mpsc::channel(1);
    tx.send(Ok(e)).await.unwrap();
    drop(tx);
    let body = Sse::new(Rx(r2)).into_response().into_body();
    String::from_utf8(to_bytes(body, 1 << 20).await.unwrap().to_vec()).unwrap()
}

#[test]
fn argomenti() {
    assert_eq!(parse_topics("").unwrap(), TOPICS.to_vec());
    assert_eq!(
        parse_topics("live=1&topics=sample%2Clink").unwrap(),
        ["sample", "link"]
    );
    assert_eq!(parse_topics("topics=nulla").unwrap_err(), "nulla");
}

#[tokio::test(start_paused = true)]
async fn ripresa_dopo_last_event_id_e_filtro() {
    let hub = Hub::new();
    for i in 0..3 {
        hub.publish("sample", &json!({"n": i}));
    }
    hub.publish("link", &json!({"event": "connected"}));
    let mut rx = start(&hub, &["sample"], 1);
    let a = text(&mut rx).await;
    assert!(
        a.contains("id: 2\n") && a.contains("event: sample\n"),
        "{a}"
    );
    let b = text(&mut rx).await;
    assert!(b.contains("id: 3\n"), "{b}");
    // Il `link` (id 4) è filtrato: il prossimo è un nuovo evento.
    hub.publish("sample", &json!({"n": 9}));
    let c = text(&mut rx).await;
    assert!(c.contains("id: 5\n") && c.contains("\"n\":9"), "{c}");
}

#[tokio::test(start_paused = true)]
async fn senza_ripresa_niente_passato_e_heartbeat_senza_id() {
    let hub = Hub::new();
    hub.publish("sample", &json!(0));
    let mut rx = start(&hub, &TOPICS, hub.latest());
    let h = text(&mut rx).await;
    assert!(
        h.contains("event: heartbeat\n") && !h.contains("id:"),
        "{h}"
    );
    hub.publish("action", &json!({"k": 1}));
    let a = text(&mut rx).await;
    assert!(a.contains("id: 2\n") && a.contains("event: action"), "{a}");
}

#[tokio::test(start_paused = true)]
async fn id_fuori_anello_dichiara_la_perdita() {
    let hub = Hub::new();
    for _ in 0..crate::events::RING + 3 {
        hub.publish("sample", &json!(0));
    }
    let mut rx = start(&hub, &TOPICS, 1);
    let r = text(&mut rx).await;
    assert!(r.contains("event: resync\n") && !r.contains("id:"), "{r}");
    let first = text(&mut rx).await;
    assert!(first.contains("id: 4\n"), "{first}");
}

#[tokio::test(start_paused = true)]
async fn live_pinga_finche_la_connessione_vive() {
    let hub = Hub::new();
    let n = Arc::new(AtomicUsize::new(0));
    let c = n.clone();
    let (tx, rx) = mpsc::channel(64);
    let h = tokio::spawn(pump(
        hub.clone(),
        tx,
        TOPICS.to_vec(),
        0,
        Some(move || {
            c.fetch_add(1, Ordering::SeqCst);
        }),
        T,
    ));
    tokio::time::sleep(Duration::from_secs(25)).await;
    assert_eq!(n.load(Ordering::SeqCst), 3, "ping a 0, 10 e 20 s");
    drop(rx);
    tokio::time::timeout(Duration::from_secs(1), h)
        .await
        .expect("il pump finisce alla chiusura del client")
        .unwrap();
    assert_eq!(n.load(Ordering::SeqCst), 3);
}
