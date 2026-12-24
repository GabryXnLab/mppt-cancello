//! Macro sul simulatore (duplex, nessuna rete): attese, `expect` vero e falso, passo rifiutato, avvisi.

use std::sync::Mutex;

use ampinvt::decode::decode_b3;
use ampinvt::frame::{ReadKind, Request};
use ampinvt::sim::SimRegulator;

use super::*;
use crate::auto::macros::Macro;
use crate::control::execute::tests::Rig;

const NOW: i64 = 1000;

fn realtime(sim: &Mutex<SimRegulator>) -> Option<Realtime> {
    let reply = sim
        .lock()
        .unwrap()
        .respond(&Request::Read(ReadKind::B3).encode());
    decode_b3(&reply.0[0].bytes).ok()
}

/// Esegue la macro `steps`; ritorna l'esito e gli avvisi mandati.
async fn run(rig: &Rig, steps: &str, with_state: bool) -> (Outcome, Vec<String>, Plan) {
    let m = Macro::parse(&format!(r#"{{"id": "m", "steps": {steps}}}"#)).unwrap();
    let (asks, flow) = m.flow();
    let mut plan = rig.plan(&asks);
    plan.flow = Some(flow.clone());
    let runner = Runner {
        bus: &rig.bus,
        store: &rig.store,
        poller: None,
        origin: "api",
    };
    let sent = Mutex::new(vec![]);
    let rt = || with_state.then(|| realtime(&rig.sim)).flatten();
    let notify = |_p: Priority, title: &str, _b: &str| sent.lock().unwrap().push(title.to_owned());
    let tz = TimeZone::get("Europe/Rome").unwrap();
    let env = FlowEnv {
        run: &runner,
        realtime: &rt,
        notify: &notify,
        tz: &tz,
    };
    let out = run_flow(&plan, &flow, &env, || NOW).await;
    let sent = sent.into_inner().unwrap();
    (out, sent, plan)
}

const WRITE: &str = r#"{"type": "write", "key": "delay_on", "value": 9}"#;
const EXPECT_OK: &str = r#"{"type": "expect", "condition": {"type": "series", "series": "batt_v", "op": ">", "value": 1.0}}"#;
const EXPECT_KO: &str = r#"{"type": "expect", "condition": {"type": "series", "series": "batt_v", "op": ">", "value": 99.0}}"#;
const LIGHT: &str = r#"{"type": "command", "key": "backlight"}"#;

#[tokio::test]
async fn a_macro_runs_in_order_with_waits_and_notices() {
    let rig = Rig::new(None);
    let steps = format!(
        r#"[{LIGHT}, {{"type": "wait", "seconds": 1}}, {WRITE}, {EXPECT_OK}, {{"type": "notify", "title": "fine"}}]"#
    );
    let t = std::time::Instant::now();
    let (out, sent, _) = run(&rig, &steps, true).await;
    assert!(t.elapsed().as_secs_f32() >= 1.0, "l'attesa c'è stata");
    assert_eq!(out.state, "applied", "{out:?}");
    assert_eq!(out.report.steps.len(), 2);
    assert_eq!(sent, vec!["fine"]);
    assert_eq!(
        ampinvt::registry::current_value("delay_on", &rig.settings()),
        Some(9)
    );
    let rows = rig.rows();
    assert_eq!(rows.len(), 2, "una riga per passo sul regolatore");
    assert_eq!(rows[0].plan_id, rows[1].plan_id);
    assert_eq!((rows[0].step, rows[1].step), (0, 1));
}

#[tokio::test]
async fn a_false_expect_stops_without_sending_the_rest() {
    let rig = Rig::new(None);
    let before = rig.settings();
    let steps = format!(r#"[{LIGHT}, {EXPECT_KO}, {WRITE}, {{"type": "notify", "title": "mai"}}]"#);
    let (out, sent, _) = run(&rig, &steps, true).await;
    assert_eq!(out.state, "expect_failed", "{out:?}");
    assert!(sent.is_empty(), "niente avviso dopo la fermata");
    assert_eq!(
        rig.settings(),
        before,
        "la scrittura dopo l'expect non è partita"
    );
    let rows = rig.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(
        (rows[0].state.as_str(), rows[1].state.as_str()),
        ("applied", "skipped")
    );
    assert!(out.notes.iter().any(|n| n.contains("NON vale")));
}

#[tokio::test]
async fn expect_without_a_recent_reading_fails() {
    let rig = Rig::new(None);
    let steps = format!(r#"[{EXPECT_OK}, {LIGHT}]"#);
    let (out, _, _) = run(&rig, &steps, false).await;
    assert_eq!(out.state, "expect_failed");
    assert_eq!(rig.rows()[0].state, "skipped");
}

#[tokio::test]
async fn an_unverified_step_stops_the_macro_and_is_never_retried() {
    let rig = Rig::new(None);
    rig.sim
        .lock()
        .unwrap()
        .inject(ampinvt::sim::Fault::EchoNoEffect);
    let steps = format!(r#"[{WRITE}, {LIGHT}, {{"type": "notify", "title": "mai"}}]"#);
    let (out, sent, _) = run(&rig, &steps, true).await;
    assert_eq!(out.state, "unverified", "{out:?}");
    assert!(sent.is_empty());
    let rows = rig.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].state, "skipped");
    let d0 = rig
        .bus
        .frames()
        .iter()
        .filter(|f| f.dir == crate::link::bus::Direction::Tx && f.bytes[1] == 0xD0)
        .count();
    assert_eq!(d0, 1, "una sola scrittura sul bus");
}

#[test]
fn the_flow_serializes_for_the_plan_response() {
    let m = Macro::parse(
        r#"{"id": "m", "steps": [{"type": "command", "key": "backlight"}, {"type": "wait", "seconds": 2}]}"#,
    )
    .unwrap();
    let j = serde_json::to_value(m.flow().1).unwrap();
    assert_eq!(
        j["items"][0],
        serde_json::json!({"type": "step", "index": 0})
    );
    assert_eq!(j["items"][1]["type"], "wait");
}

#[tokio::test]
async fn a_timed_step_arms_its_return_before_the_waits_that_follow() {
    let rig = Rig::new(None);
    let steps = r#"[{"type": "command", "key": "block_charge", "duration_s": 60}, {"type": "notify", "title": "dopo"}]"#;
    let m = Macro::parse(&format!(r#"{{"id": "m", "steps": {steps}}}"#)).unwrap();
    let (asks, flow) = m.flow();
    let plan = rig.plan(&asks);
    let runner = Runner {
        bus: &rig.bus,
        store: &rig.store,
        poller: None,
        origin: "api",
    };
    // Il passo `notify` guarda l'archivio mentre la macro è ancora in corso.
    let armed_during = Mutex::new(0);
    let notify = |_p: Priority, _t: &str, _b: &str| {
        *armed_during.lock().unwrap() = rig.store.lock().unwrap().armed_timed().unwrap().len();
    };
    let env = FlowEnv {
        run: &runner,
        realtime: &|| None,
        notify: &notify,
        tz: &TimeZone::UTC,
    };
    let out = run_flow(&plan, &flow, &env, || NOW).await;
    assert_eq!(out.state, "applied", "{out:?}");
    assert_eq!(*armed_during.lock().unwrap(), 1);
}
