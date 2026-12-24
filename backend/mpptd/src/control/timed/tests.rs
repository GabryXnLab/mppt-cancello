//! be-43: scadenza normale, riavvio del servizio a metà (archivio su file riaperto, bus nuovo), collegamento giù
//! alla scadenza con avviso ripetuto e ritorno appena torna.

use std::sync::{Arc, Mutex};

use ampinvt::decode::Settings;
use ampinvt::registry::Limits;
use ampinvt::sim::SimRegulator;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::control::plan::{plan, Ask, Ctx};
use crate::link::bus::{spawn, BusConfig};
use crate::store::Store;

const NOW: i64 = 10_000;

type Sim = Arc<Mutex<SimRegulator>>;

/// Bus nuovo verso lo stesso simulatore (il regolatore resta acceso mentre il servizio riparte).
fn bus_to(sim: &Sim) -> BusHandle {
    let (a, mut b) = duplex(4096);
    let sim = sim.clone();
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        while b.read_exact(&mut req).await.is_ok() {
            let reply = sim.lock().unwrap().respond(&req);
            for c in reply.0 {
                if b.write_all(&c.bytes).await.is_err() {
                    return;
                }
            }
        }
    });
    spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: Duration::from_millis(150),
            silent_after: 3,
            ring: 256,
        },
    )
    .0
}

fn blocked(sim: &Sim) -> bool {
    let f = sim
        .lock()
        .unwrap()
        .respond(&Request::Read(ampinvt::frame::ReadKind::B3).encode())
        .bytes();
    ampinvt::decode::decode_b3(&f)
        .unwrap()
        .charge
        .blocked_remotely()
}

/// Blocca la carica per `d` secondi a `NOW` e arma il ritorno.
async fn block_for(sim: &Sim, bus: &BusHandle, store: &SharedStore, d: i64) -> i64 {
    let s: Settings = sim.lock().unwrap().settings();
    let l = Limits::default();
    let p = plan(
        &[Ask::Command {
            key: "block_charge".into(),
            duration_s: Some(d),
        }],
        &Ctx {
            settings: &s,
            limits: &l,
            actor: "admin-sub",
            now: NOW,
        },
    )
    .unwrap();
    let run = Runner {
        bus,
        store,
        poller: None,
        origin: "api",
    };
    let rep = execute(&p, &run, || NOW).await;
    assert_eq!(rep.state, StepState::Applied, "{rep:?}");
    let ids = arm(store, &p, &rep, NOW);
    assert_eq!(ids.len(), 1);
    ids[0]
}

fn mem_store() -> SharedStore {
    Arc::new(Mutex::new(Store::open_in_memory().unwrap()))
}

#[tokio::test]
async fn timed_normal_expiry_reverts_with_verification() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    let id = block_for(&sim, &bus, &store, 300).await;
    assert!(blocked(&sim));

    assert!(tick(&store, Some(&bus), NOW + 299).await.is_empty());
    assert!(blocked(&sim), "prima della scadenza nulla parte");

    assert!(tick(&store, Some(&bus), NOW + 300).await.is_empty());
    assert!(!blocked(&sim));
    let st = store.lock().unwrap();
    let t = st.timed(id).unwrap();
    assert_eq!((t.state.as_str(), t.attempts), ("reverted", 1));
    let a = &st.actions(1).unwrap()[0];
    assert_eq!(
        (a.key.as_str(), a.origin.as_str(), a.state.as_str()),
        ("allow_charge", ACTOR, "applied")
    );
    assert!(st.armed_timed().unwrap().is_empty());
}

#[tokio::test]
async fn timed_survives_service_restart() {
    let dir = std::env::temp_dir().join(format!("mpptd-timed-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("m.sqlite");
    let sim: Sim = Arc::default();
    let id = {
        let store: SharedStore = Arc::new(Mutex::new(Store::open(&db).unwrap()));
        let bus = bus_to(&sim);
        block_for(&sim, &bus, &store, 600).await
        // servizio fermato qui: bus e archivio chiusi
    };
    let store: SharedStore = Arc::new(Mutex::new(Store::open(&db).unwrap()));
    let bus = bus_to(&sim);
    assert_eq!(store.lock().unwrap().armed_timed().unwrap().len(), 1);
    assert!(tick(&store, Some(&bus), NOW + 600).await.is_empty());
    assert!(!blocked(&sim));
    assert_eq!(store.lock().unwrap().timed(id).unwrap().state, "reverted");
    drop(store);
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn timed_link_down_alerts_repeatedly_then_reverts() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    let id = block_for(&sim, &bus, &store, 300).await;
    let due = NOW + 300;

    let a = tick(&store, None, due).await;
    assert_eq!(a.len(), 1);
    assert_eq!((a[0].timed_id, a[0].attempts), (id, 1));
    assert!(a[0].detail.contains("collegamento giù"));
    assert!(blocked(&sim));

    assert!(
        tick(&store, None, due + RETRY_S - 1).await.is_empty(),
        "non più di un avviso ogni RETRY_S"
    );
    let a = tick(&store, None, due + RETRY_S).await;
    assert_eq!(a[0].attempts, 2, "avviso ripetuto");

    // Il collegamento torna.
    assert!(tick(&store, Some(&bus), due + 2 * RETRY_S).await.is_empty());
    assert!(!blocked(&sim));
    let t = store.lock().unwrap().timed(id).unwrap();
    assert_eq!((t.state.as_str(), t.attempts), ("reverted", 3));
}

#[tokio::test]
async fn timed_only_applied_or_unverified_steps_are_armed() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    sim.lock().unwrap().inject(ampinvt::sim::Fault::Silence);
    let s = sim.lock().unwrap().settings();
    let l = Limits::default();
    let p = plan(
        &[Ask::Command {
            key: "block_charge".into(),
            duration_s: Some(60),
        }],
        &Ctx {
            settings: &s,
            limits: &l,
            actor: "a",
            now: NOW,
        },
    )
    .unwrap();
    let run = Runner {
        bus: &bus,
        store: &store,
        poller: None,
        origin: "api",
    };
    let rep = execute(&p, &run, || NOW).await;
    assert_eq!(rep.state, StepState::Failed);
    assert!(arm(&store, &p, &rep, NOW).is_empty());
}

#[tokio::test]
async fn timed_states_for_the_ui_and_action_events() {
    let store = mem_store();
    let id = store
        .lock()
        .unwrap()
        .insert_timed(&TimedRow {
            id: 0,
            plan_id: "p1".into(),
            actor: "admin-sub".into(),
            key: "block_charge".into(),
            revert_key: "allow_charge".into(),
            started: 1,
            due: 2,
            state: "armed".into(),
            attempts: 0,
            last_try: None,
            detail: String::new(),
        })
        .unwrap();
    let t = store.lock().unwrap().timed(id).unwrap();
    assert_eq!(api_state(&t), "armed");
    assert_eq!(to_json(&t)["due"], 2);

    // Il ciclo (senza collegamento) annuncia l'armo e poi il ritorno fallito.
    let hub = Hub::new();
    let link = Arc::new(Link::new());
    let h = tokio::spawn(run(link, store.clone(), hub.clone(), |_| {}));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    h.abort();
    let states: Vec<String> = hub
        .since(0)
        .events
        .iter()
        .filter(|e| e.topic == "action")
        .map(|e| {
            let v: serde_json::Value = serde_json::from_str(&e.data).unwrap();
            v["timed"]["state"].as_str().unwrap().to_string()
        })
        .collect();
    assert_eq!(states, ["armed", "return_failed"]);
    let t = store.lock().unwrap().timed(id).unwrap();
    assert_eq!(api_state(&t), "return_failed");
    store
        .lock()
        .unwrap()
        .note_timed_try(id, "reverted", 3, "ok")
        .unwrap();
    let t = store.lock().unwrap().timed(id).unwrap();
    assert_eq!(api_state(&t), "returned");
    assert_eq!(store.lock().unwrap().timed_list(10).unwrap().len(), 1);
}

#[tokio::test]
async fn timed_a_newer_command_is_not_undone_by_the_older_return() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    let first = block_for(&sim, &bus, &store, 300).await;
    let second = block_for(&sim, &bus, &store, 1800).await;

    assert!(tick(&store, Some(&bus), NOW + 300).await.is_empty());
    assert!(blocked(&sim), "vale l'ultima durata chiesta");
    {
        let st = store.lock().unwrap();
        let armed: Vec<i64> = st.armed_timed().unwrap().iter().map(|t| t.id).collect();
        assert_eq!(armed, [second]);
        assert!(st.timed(first).unwrap().detail.contains("sostituita"));
    }
    assert!(tick(&store, Some(&bus), NOW + 1800).await.is_empty());
    assert!(!blocked(&sim));
}

#[tokio::test]
async fn timed_a_restart_between_send_and_arm_keeps_the_return() {
    let sim: Sim = Arc::default();
    // Il regolatore esegue ma la risposta non arriva prima che il servizio si fermi.
    let (a, mut b) = duplex(4096);
    let s = sim.clone();
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        while b.read_exact(&mut req).await.is_ok() {
            s.lock().unwrap().respond(&req);
        }
    });
    let mute = spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: Duration::from_secs(60),
            silent_after: 3,
            ring: 16,
        },
    )
    .0;
    let store = mem_store();
    let settings = sim.lock().unwrap().settings();
    // Durata enorme: la scadenza resta nel futuro anche per il giro con l'orologio vero.
    let d = 10_000_000_000;
    let p = plan(
        &[Ask::Command {
            key: "block_charge".into(),
            duration_s: Some(d),
        }],
        &Ctx {
            settings: &settings,
            limits: &Limits::default(),
            actor: "a",
            now: NOW,
        },
    )
    .unwrap();
    let st = store.clone();
    let task = tokio::spawn(async move {
        let run = Runner {
            bus: &mute,
            store: &st,
            poller: None,
            origin: "api",
        };
        let rep = execute(&p, &run, || NOW).await;
        arm(&st, &p, &rep, NOW)
    });
    for _ in 0..200 {
        if blocked(&sim) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(blocked(&sim));
    task.abort();
    let _ = task.await;

    // Riavvio: il giro del servizio riprende gli invii interrotti.
    let h = tokio::spawn(run(
        Arc::new(Link::new()),
        store.clone(),
        Hub::new(),
        |_| {},
    ));
    tokio::time::sleep(Duration::from_millis(300)).await;
    h.abort();
    let bus = bus_to(&sim);
    assert!(tick(&store, Some(&bus), NOW + d).await.is_empty());
    assert!(!blocked(&sim), "il ritorno non si è perso");
}

#[tokio::test]
async fn timed_a_command_not_executed_leaves_no_row() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    sim.lock().unwrap().inject(ampinvt::sim::Fault::Silence);
    let settings = sim.lock().unwrap().settings();
    let p = plan(
        &[Ask::Command {
            key: "block_charge".into(),
            duration_s: Some(60),
        }],
        &Ctx {
            settings: &settings,
            limits: &Limits::default(),
            actor: "a",
            now: NOW,
        },
    )
    .unwrap();
    let run = Runner {
        bus: &bus,
        store: &store,
        poller: None,
        origin: "api",
    };
    execute(&p, &run, || NOW).await;
    let st = store.lock().unwrap();
    st.recover_sending().unwrap();
    assert!(st.timed_list(10).unwrap().is_empty());
}
