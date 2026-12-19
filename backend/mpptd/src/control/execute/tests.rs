//! I cinque casi di be-41 col simulatore su un `duplex`: accettata, rifiutata (EE 03), eco senza effetto, silenzio,
//! collegamento caduto a metà. Nessuna rete, nessuna porta.

use std::sync::{Arc, Mutex};

use ampinvt::decode::Settings;
use ampinvt::frame::{Write, WriteData};
use ampinvt::registry::Limits;
use ampinvt::sim::{Fault, SimRegulator};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};

use super::*;
use crate::control::plan::{plan, Ask, Ctx};
use crate::link::bus::{spawn, BusConfig};
use crate::store::Store;

const NOW: i64 = 1000;

pub(crate) type Sim = Arc<Mutex<SimRegulator>>;

/// Lato regolatore: risponde col simulatore; dopo `close_after` richieste chiude il trasporto.
fn side(mut io: DuplexStream, sim: Sim, close_after: Option<usize>) {
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        let mut n = 0;
        while io.read_exact(&mut req).await.is_ok() {
            n += 1;
            let reply = sim.lock().unwrap().respond(&req);
            for c in reply.0 {
                if io.write_all(&c.bytes).await.is_err() {
                    return;
                }
            }
            if close_after.is_some_and(|m| n >= m) {
                return;
            }
        }
    });
}

pub(crate) struct Rig {
    pub(crate) sim: Sim,
    pub(crate) bus: BusHandle,
    pub(crate) store: SharedStore,
}

impl Rig {
    pub(crate) fn new(close_after: Option<usize>) -> Self {
        let sim: Sim = Arc::new(Mutex::new(SimRegulator::new()));
        let (a, b) = duplex(4096);
        side(b, sim.clone(), close_after);
        let (bus, _j) = spawn(
            a,
            BusConfig {
                gap: Duration::from_millis(1),
                response_timeout: Duration::from_millis(150),
                silent_after: 3,
                ring: 256,
            },
        );
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        Self { sim, bus, store }
    }

    pub(crate) fn settings(&self) -> Settings {
        self.sim.lock().unwrap().settings()
    }

    pub(crate) fn plan(&self, asks: &[Ask]) -> Plan {
        let (s, l) = (self.settings(), Limits::default());
        plan(
            asks,
            &Ctx {
                settings: &s,
                limits: &l,
                actor: "admin-sub",
                now: NOW,
            },
        )
        .unwrap()
    }

    async fn run(&self, p: &Plan) -> Report {
        let r = Runner {
            bus: &self.bus,
            store: &self.store,
            poller: None,
            origin: "api",
        };
        execute(p, &r, || NOW + 1).await
    }

    pub(crate) fn rows(&self) -> Vec<ActionRow> {
        let mut v = self.store.lock().unwrap().actions(100).unwrap();
        v.reverse();
        v
    }

    fn tx_count(&self, frame: &[u8; 8]) -> usize {
        self.bus
            .frames()
            .iter()
            .filter(|f| f.dir == Direction::Tx && f.bytes == frame)
            .count()
    }
}

fn float(v: i64) -> Ask {
    Ask::Write {
        key: "float_voltage".into(),
        value: v,
    }
}

#[tokio::test]
async fn execute_write_accepted_is_applied_and_logged() {
    let rig = Rig::new(None);
    let before = i64::from(rig.settings().float_cv);
    let p = rig.plan(&[float(before - 10)]);
    let rep = rig.run(&p).await;
    assert_eq!(rep.state, StepState::Applied, "{rep:?}");
    assert_eq!(rep.steps[0].observed, Some(before - 10));
    assert_eq!(i64::from(rig.settings().float_cv), before - 10);
    let rows = rig.rows();
    assert_eq!(rows.len(), 1);
    let r = &rows[0];
    assert_eq!(
        (r.state.as_str(), r.kind.as_str(), r.class.as_str()),
        ("applied", "write", "danger")
    );
    assert_eq!(
        (r.before, r.after, r.observed),
        (Some(before), Some(before - 10), Some(before - 10))
    );
    assert_eq!(r.tx_hex, hex(&p.steps[0].frame));
    assert_eq!(
        r.rx_hex.as_deref(),
        Some(r.tx_hex.as_str()),
        "eco = frame inviato"
    );
    assert_eq!(r.plan_id, p.id);
    assert_eq!(
        rig.store.lock().unwrap().settings_sources().unwrap(),
        ["post_write"]
    );
    assert_eq!(rig.tx_count(&p.steps[0].frame), 1);
}

#[tokio::test]
async fn execute_write_rejected_ee03_stops_the_plan() {
    let rig = Rig::new(None);
    let s = rig.settings();
    // Il piano rifiuterebbe 655,35 V: un frame grezzo la porta al regolatore, che risponde EE 03.
    let f = Request::Write(Write::new(0x22, WriteData::U16(0xFFFF)).unwrap()).encode();
    let p = rig.plan(&[
        Ask::Raw { bytes: f.to_vec() },
        float(i64::from(s.float_cv) - 10),
    ]);
    let rep = rig.run(&p).await;
    assert_eq!(rep.state, StepState::Rejected, "{rep:?}");
    assert!(
        rep.steps[0].detail.contains("EE 03"),
        "{}",
        rep.steps[0].detail
    );
    assert_eq!(rep.steps[1].state, StepState::Skipped);
    assert_eq!(rig.settings(), s, "nulla cambiato");
    let rows = rig.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].state, "rejected");
    assert!(rows[0].rx_hex.as_deref().unwrap().starts_with("01 EE 03"));
    assert_eq!(
        (rows[1].state.as_str(), rows[1].rx_hex.as_deref()),
        ("skipped", None)
    );
    assert_eq!(
        rig.tx_count(&p.steps[1].frame),
        0,
        "il passo dopo non parte"
    );
}

#[tokio::test]
async fn execute_echo_without_effect_is_unverified() {
    let rig = Rig::new(None);
    let before = i64::from(rig.settings().float_cv);
    rig.sim.lock().unwrap().inject(Fault::EchoNoEffect);
    let p = rig.plan(&[float(before - 10), float(before - 20)]);
    let rep = rig.run(&p).await;
    assert_eq!(rep.state, StepState::Unverified, "{rep:?}");
    assert_eq!(rep.steps[0].observed, Some(before));
    assert_eq!(rep.steps[1].state, StepState::Skipped);
    assert_eq!(rig.tx_count(&p.steps[0].frame), 1, "mai un secondo invio");
    assert_eq!(rig.tx_count(&p.steps[1].frame), 0);
    assert_eq!(rig.rows()[0].state, "unverified");
}

#[tokio::test]
async fn execute_command_verified_on_b3_and_silence_fails() {
    let rig = Rig::new(None);
    let block = Ask::Command {
        key: "block_charge".into(),
        duration_s: Some(300),
    };
    let rep = rig.run(&rig.plan(std::slice::from_ref(&block))).await;
    assert_eq!(rep.state, StepState::Applied, "{rep:?}");
    assert_eq!(rep.steps[0].observed, Some(1));
    assert_eq!(rig.rows()[0].duration_s, Some(300));

    rig.sim.lock().unwrap().inject(Fault::Silence);
    let p = rig.plan(&[Ask::Command {
        key: "allow_charge".into(),
        duration_s: None,
    }]);
    let rep = rig.run(&p).await;
    assert_eq!(rep.state, StepState::Failed, "{rep:?}");
    assert!(rep.steps[0].detail.contains("nessuna risposta"));
    let rows = rig.rows();
    assert_eq!(
        (rows[1].state.as_str(), rows[1].rx_hex.as_deref()),
        ("failed", None)
    );
    assert_eq!(
        rig.tx_count(&p.steps[0].frame),
        1,
        "il silenzio non si ritenta"
    );
}

#[tokio::test]
async fn execute_link_drop_midway_fails_and_skips_rest() {
    // Passo 1: scrittura + rilettura B2 (2 richieste), poi il trasporto si chiude.
    let rig = Rig::new(Some(2));
    let before = i64::from(rig.settings().float_cv);
    let p = rig.plan(&[float(before - 10), float(before - 20), float(before - 30)]);
    let rep = rig.run(&p).await;
    let states: Vec<_> = rep.steps.iter().map(|s| s.state).collect();
    assert_eq!(
        states,
        [StepState::Applied, StepState::Failed, StepState::Skipped],
        "{rep:?}"
    );
    assert_eq!(rep.state, StepState::Failed);
    assert_eq!(rig.rows().len(), 3);
}

#[tokio::test]
async fn execute_expired_plan_sends_nothing() {
    let rig = Rig::new(None);
    let p = rig.plan(&[float(i64::from(rig.settings().float_cv) - 10)]);
    let r = Runner {
        bus: &rig.bus,
        store: &rig.store,
        poller: None,
        origin: "api",
    };
    let rep = execute(&p, &r, || p.expires).await;
    assert_eq!(rep.state, StepState::Failed);
    assert_eq!(rig.tx_count(&p.steps[0].frame), 0);
}
