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

/// Scrive un parametro direttamente nel simulatore.
fn set_output_mode(sim: &Sim, mode: u8) {
    use ampinvt::frame::{Write, WriteData};
    let w = Write::new(0x0C, WriteData::U8(mode)).unwrap();
    sim.lock().unwrap().respond(&Request::Write(w).encode());
}

fn load_is_on(sim: &Sim) -> bool {
    let f = sim
        .lock()
        .unwrap()
        .respond(&Request::Read(ampinvt::frame::ReadKind::B3).encode())
        .bytes();
    let rt = ampinvt::decode::decode_b3(&f).unwrap();
    rt.outputs.dc_output_on()
}

/// Il simulatore riceve ed esegue, ma la risposta non arriva mai; con `close` cade anche il collegamento.
fn deaf_bus(sim: &Sim, close: bool) -> BusHandle {
    let (a, mut b) = duplex(4096);
    let sim = sim.clone();
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        while b.read_exact(&mut req).await.is_ok() {
            sim.lock().unwrap().respond(&req);
            if close {
                return;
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

/// Invia `key` a tempo per `d` secondi a `NOW` e passa per `arm`, come fanno API e regole.
async fn send_timed(
    sim: &Sim,
    bus: &BusHandle,
    store: &SharedStore,
    key: &str,
    d: i64,
) -> (StepState, Vec<i64>) {
    let s = sim.lock().unwrap().settings();
    let p = plan(
        &[Ask::Command {
            key: key.into(),
            duration_s: Some(d),
        }],
        &Ctx {
            settings: &s,
            limits: &Limits::default(),
            actor: "a",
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
    (rep.state, arm(store, &p, &rep, NOW))
}

/// Il difetto: carico spento davvero, risposta persa (silenzio o collegamento caduto), nessun ritorno.
#[tokio::test]
async fn timed_a_reply_lost_after_the_send_keeps_the_return() {
    for close in [false, true] {
        let sim: Sim = Arc::default();
        set_output_mode(&sim, 4);
        let store = mem_store();
        let deaf = deaf_bus(&sim, close);
        let (state, ids) = send_timed(&sim, &deaf, &store, "load_off", 60).await;
        assert_eq!(state, StepState::Failed, "l'esito resta onesto");
        assert!(!load_is_on(&sim), "il regolatore ha eseguito");
        assert_eq!(ids.len(), 1, "close={close}: il ritorno si è perso");

        let bus = bus_to(&sim);
        assert!(tick(&store, Some(&bus), NOW + 59).await.is_empty());
        assert!(!load_is_on(&sim), "la durata chiesta vale");
        assert!(tick(&store, Some(&bus), NOW + 60).await.is_empty());
        assert!(load_is_on(&sim), "carico rimesso alla scadenza");
        let t = store.lock().unwrap().timed(ids[0]).unwrap();
        assert_eq!(t.state, "reverted");
    }
}

/// Senza eco il comando nuovo può non essere partito: il ritorno di quello vecchio resta alla sua scadenza.
#[tokio::test]
async fn timed_a_lost_reply_does_not_replace_the_older_return() {
    let sim: Sim = Arc::default();
    let store = mem_store();
    let first = block_for(&sim, &bus_to(&sim), &store, 300).await;
    let deaf = deaf_bus(&sim, false);
    let (_, ids) = send_timed(&sim, &deaf, &store, "block_charge", 1800).await;
    let armed: Vec<i64> = {
        let st = store.lock().unwrap();
        st.armed_timed().unwrap().iter().map(|t| t.id).collect()
    };
    assert_eq!(armed, [first, ids[0]]);
    assert!(tick(&store, Some(&bus_to(&sim)), NOW + 300)
        .await
        .is_empty());
    assert!(!blocked(&sim));
}

/// Il regolatore rifiuta il ritorno (`EE 01`): se il carico è già acceso è finita, altrimenti si avvisa e si ritenta.
#[tokio::test]
async fn timed_a_refused_return_ends_only_if_the_state_is_already_safe() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    // Uscita non in modalità remota: `load_off` rifiutato, ma il rifiuto si perde.
    let deaf = deaf_bus(&sim, false);
    let (_, ids) = send_timed(&sim, &deaf, &store, "load_off", 60).await;
    assert!(load_is_on(&sim));
    assert!(
        tick(&store, Some(&bus), NOW + 60).await.is_empty(),
        "niente avvisi ogni minuto per sempre"
    );
    let t = store.lock().unwrap().timed(ids[0]).unwrap();
    assert_eq!(t.state, "reverted", "{}", t.detail);

    set_output_mode(&sim, 4);
    let (_, ids) = send_timed(&sim, &bus, &store, "load_off", 60).await;
    set_output_mode(&sim, 1);
    assert!(!load_is_on(&sim));
    let alerts = tick(&store, Some(&bus), NOW + 60).await;
    assert_eq!(alerts.len(), 1, "carico ancora spento: avviso");
    let t = store.lock().unwrap().timed(ids[0]).unwrap();
    assert_eq!((t.state.as_str(), t.attempts), ("armed", 1));
}

/// Il ritorno resta senza risposta ma la rilettura dice che il carico è acceso: chiuso, senza avvisi.
#[tokio::test]
async fn timed_a_silent_return_is_judged_by_the_reread() {
    let sim: Sim = Arc::default();
    set_output_mode(&sim, 4);
    let bus = bus_to(&sim);
    let store = mem_store();
    let (_, ids) = send_timed(&sim, &bus, &store, "load_off", 60).await;
    assert!(!load_is_on(&sim));
    sim.lock().unwrap().inject(ampinvt::sim::Fault::Silence);
    assert!(tick(&store, Some(&bus), NOW + 60).await.is_empty());
    assert!(load_is_on(&sim));
    let t = store.lock().unwrap().timed(ids[0]).unwrap();
    assert_eq!(t.state, "reverted", "{}", t.detail);
}

/// L'attesa della risposta persa non sposta in avanti la scadenza.
#[tokio::test]
async fn timed_a_lost_reply_keeps_the_deadline_written_before_the_send() {
    let sim: Sim = Arc::default();
    let store = mem_store();
    let deaf = deaf_bus(&sim, false);
    let s = sim.lock().unwrap().settings();
    let p = plan(
        &[Ask::Command {
            key: "block_charge".into(),
            duration_s: Some(60),
        }],
        &Ctx {
            settings: &s,
            limits: &Limits::default(),
            actor: "a",
            now: NOW,
        },
    )
    .unwrap();
    let run = Runner {
        bus: &deaf,
        store: &store,
        poller: None,
        origin: "api",
    };
    let rep = execute(&p, &run, || NOW).await;
    let ids = arm(&store, &p, &rep, NOW + 3);
    let t = store.lock().unwrap().timed(ids[0]).unwrap();
    assert_eq!((t.started, t.due), (NOW, NOW + 60));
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

/// Nessun ritorno solo quando è certo che il regolatore non ha eseguito: rifiuto (`EE`) o invio mai partito.
#[tokio::test]
async fn timed_a_command_not_executed_leaves_no_row() {
    let sim: Sim = Arc::default();
    let bus = bus_to(&sim);
    let store = mem_store();
    let (state, ids) = send_timed(&sim, &bus, &store, "load_off", 60).await;
    assert_eq!((state, ids), (StepState::Rejected, vec![]));

    // Bus occupato oltre la scadenza dell'invio: il comando in coda non parte.
    let (a, _held) = duplex(4096);
    let busy = spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: crate::control::execute::STEP_VALID_FOR + Duration::from_secs(5),
            silent_after: 3,
            ring: 16,
        },
    )
    .0;
    tokio::time::pause();
    let b = busy.clone();
    tokio::spawn(async move {
        let read = Request::Read(ampinvt::frame::ReadKind::B3);
        let long = Duration::from_secs(60);
        let _ = b
            .request(read, crate::link::bus::Priority::Control, long)
            .await;
    });
    tokio::task::yield_now().await;
    let (state, ids) = send_timed(&sim, &busy, &store, "block_charge", 60).await;
    assert_eq!((state, ids), (StepState::Failed, vec![]));

    let st = store.lock().unwrap();
    st.recover_sending().unwrap();
    assert!(st.timed_list(10).unwrap().is_empty());
}
