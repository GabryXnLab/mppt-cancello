//! Sandbox e giri degli script col simulatore su un `duplex` (nessuna rete, nessuna porta): ciclo infinito fermato,
//! `eval`/`import` rifiutati, accesso negato senza permesso, un solo `apply` per giro, uno script che replica una
//! regola nel motore.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ampinvt::decode::{Alarms, ChargeBits, OutputBits};
use ampinvt::sim::SimRegulator;
use jiff::tz::TimeZone;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::auto::engine::Engine;
use crate::control::gate::Gate;
use crate::link::bus::{spawn, BusConfig, BusHandle, Direction};
use crate::notify::Notifier;
use crate::store::Store;

const NOW: i64 = 1_796_731_200;

struct Rig {
    sim: Arc<Mutex<SimRegulator>>,
    bus: BusHandle,
    store: SharedStore,
    notifier: Arc<Notifier>,
    limits: Limits,
    site: Site,
    tz: TimeZone,
    gate: Arc<Gate>,
}

impl Rig {
    fn new() -> Self {
        let sim = Arc::new(Mutex::new(SimRegulator::new()));
        let (a, mut b) = duplex(4096);
        let s = sim.clone();
        tokio::spawn(async move {
            let mut req = [0u8; 8];
            while b.read_exact(&mut req).await.is_ok() {
                let reply = s.lock().unwrap().respond(&req);
                for c in reply.0 {
                    if b.write_all(&c.bytes).await.is_err() {
                        return;
                    }
                }
            }
        });
        let (bus, _) = spawn(
            a,
            BusConfig {
                gap: Duration::from_millis(1),
                response_timeout: Duration::from_millis(150),
                silent_after: 3,
                ring: 256,
            },
        );
        let store: SharedStore = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        Self {
            sim,
            bus,
            notifier: Arc::new(Notifier::new(store.clone(), Default::default()).unwrap()),
            store,
            limits: Limits::default(),
            site: Site::default(),
            tz: TimeZone::get("Europe/Rome").unwrap(),
            gate: Arc::default(),
        }
    }

    fn settings(&self) -> Settings {
        self.sim.lock().unwrap().settings()
    }

    fn env<'a>(&'a self, s: &'a Settings) -> Env<'a> {
        Env {
            store: &self.store,
            bus: Some(&self.bus),
            poller: None,
            notifier: Some(&self.notifier),
            settings: Some(s),
            settings_age_s: Some(0),
            identity_ok: true,
            limits: &self.limits,
            site: &self.site,
            tz: &self.tz,
            gate: &self.gate,
        }
    }

    fn tx(&self) -> usize {
        self.bus
            .frames()
            .iter()
            .filter(|f| f.dir == Direction::Tx)
            .count()
    }
}

fn rt(batt_cv: u16) -> Realtime {
    Realtime {
        alarms: Alarms(0),
        charge: ChargeBits(0),
        outputs: OutputBits(0),
        pv_dv: 0,
        batt_cv,
        charge_ca: 0,
        temp_int_dc: 200,
        temp_batt_dc: 100,
        today_wh: 0,
        total_wh: 0,
    }
}

fn obs(batt_cv: u16) -> Obs {
    Obs {
        realtime: Some(rt(batt_cv)),
        sample_ts: Some(NOW),
    }
}

fn script(source: &str, perms: &str) -> Script {
    Script::parse(
        &serde_json::json!({
            "id": "s", "trigger": {"type": "event", "name": "link.connected"},
            "permissions": serde_json::from_str::<serde_json::Value>(perms).unwrap(),
            "source": source,
        })
        .to_string(),
    )
    .unwrap()
}

fn inputs(rig: &Rig, s: &Settings, sc: &Script) -> Inputs {
    Inputs::new(sc, &rig.env(s), &obs(1250), NOW)
}

#[tokio::test]
async fn script_infinite_loop_is_stopped() {
    let rig = Rig::new();
    let s = rig.settings();
    for src in [
        "loop {}",
        "let x = 0; while true { x += 1; }",
        "fn f(n) { f(n + 1) } f(0)",
        r#"let s = "x"; loop { s += s; }"#,
    ] {
        let sc = script(src, "{}");
        let t = Instant::now();
        let o = run(&sc.source, inputs(&rig, &s, &sc));
        assert!(o.error.is_some(), "{src}: {o:?}");
        assert!(t.elapsed() < Duration::from_secs(2), "{src}: troppo lento");
    }
    // Il ciclo infinito nel motore: un giro `ko`, niente sul bus.
    let sc = script("loop { notify(\"mai\"); }", "{}");
    let o = run(&sc.source, inputs(&rig, &s, &sc));
    assert!(o.error.unwrap().contains("notify"));
    let sc = script("loop {}", "{}");
    let o = run(&sc.source, inputs(&rig, &s, &sc));
    assert!(o.error.unwrap().starts_with("fermato"));
    let out = act(&sc, &rig.env(&s), &obs(1250), NOW).await;
    assert!(
        !out[0].ok && out[0].detail.starts_with("fermato"),
        "{out:?}"
    );
    assert_eq!(rig.tx(), 0);
}

#[test]
fn script_sandbox_refuses_eval_import_and_bad_sources() {
    assert!(check("let x = 1 + 2; x").is_ok());
    assert!(check(r#"eval("1")"#).is_err());
    assert!(check(r#"import "x" as y;"#).is_err());
    assert!(check("let = ;").is_err());
    assert!(check("  ").is_err());
    assert!(check(&"1;".repeat(MAX_SOURCE)).is_err());
    let bad = serde_json::json!({"id": "s", "trigger": {"type": "no_data", "for_s": 60}, "source": "eval(\"1\")"});
    assert!(Script::parse(&bad.to_string()).is_err());
}

#[tokio::test]
async fn script_without_permission_is_denied_off_the_bus() {
    let rig = Rig::new();
    let s = rig.settings();
    let src = r#"apply(plan(#{type: "command", key: "backlight"}))"#;
    let sc = script(src, "{}");
    let o = run(&sc.source, inputs(&rig, &s, &sc));
    assert!(o.error.as_deref().unwrap().contains("may_command"), "{o:?}");
    assert!(o.apply.is_none());
    let out = act(&sc, &rig.env(&s), &obs(1250), NOW).await;
    assert!(
        !out[0].ok && out[0].detail.contains("may_command"),
        "{out:?}"
    );
    // Scrittura senza `may_write`, anche con `may_command`; il carico senza `may_touch_load`.
    let float = i64::from(s.float_cv) - 10;
    let w = script(
        &format!(r#"plan(#{{type: "write", key: "float_voltage", value: {float}}})"#),
        r#"{"may_command": true}"#,
    );
    let o = run(&w.source, inputs(&rig, &s, &w));
    assert!(o.error.unwrap().contains("may_write"));
    let l = script(
        r#"plan(#{type: "command", key: "load_off", duration_s: 60})"#,
        r#"{"may_command": true}"#,
    );
    let o = run(&l.source, inputs(&rig, &s, &l));
    assert!(o.error.unwrap().contains("may_touch_load"));
    // Fuori dal registro: `D0 11`, `D0 0A` non si rappresentano, né altro che comandi e scritture.
    let all = r#"{"may_command": true, "may_write": true, "may_touch_load": true}"#;
    for src in [
        r#"plan(#{type: "write", key: "model_code", value: 1})"#,
        r#"plan(#{type: "write", key: "nominal_voltage", value: 1})"#,
        r#"plan(#{type: "raw", bytes: [1, 222, 0, 0, 0, 0, 0, 223]})"#,
        r#"plan(#{type: "clock"})"#,
    ] {
        let sc = script(src, all);
        let o = run(&sc.source, inputs(&rig, &s, &sc));
        assert!(o.error.is_some() && o.plans.is_empty(), "{src}: {o:?}");
    }
    assert_eq!(rig.tx(), 0);
}

#[tokio::test]
async fn script_with_permission_applies_once_as_script_actor() {
    let rig = Rig::new();
    let s = rig.settings();
    let src = r#"
        let st = state();
        if st.batt_v > 1.0 {
            let p = plan(#{type: "command", key: "backlight"});
            print(p.class);
            apply(p);
        }
    "#;
    let sc = script(src, r#"{"may_command": true}"#);
    let out = act(&sc, &rig.env(&s), &obs(1250), NOW).await;
    assert_eq!(out.len(), 1);
    assert!(out[0].ok, "{out:?}");
    let rows = rig.store.lock().unwrap().actions(10).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].actor.as_str(), rows[0].origin.as_str()),
        ("script:s", "automation")
    );
    assert_eq!(out[0].action_ids, vec![rows[0].id]);

    // Un solo apply per giro e un piano una volta sola: lo script finisce in errore e non agisce.
    let perms = r#"{"may_command": true}"#;
    for src in [
        r#"let p = plan(#{type: "command", key: "backlight"}); apply(p); apply(p);"#,
        r#"apply(plan(#{type: "command", key: "backlight"})); apply(plan(#{type: "command", key: "backlight"}));"#,
        r#"let p = plan(#{type: "command", key: "backlight"}); try { apply(p); apply(p); } catch {} apply(p);"#,
    ] {
        let sc = script(src, perms);
        let out = act(&sc, &rig.env(&s), &obs(1250), NOW).await;
        assert!(
            !out[0].ok && out[0].detail.contains("apply"),
            "{src}: {out:?}"
        );
    }
    assert_eq!(rig.store.lock().unwrap().actions(10).unwrap().len(), 1);
}

#[tokio::test]
async fn script_reads_state_settings_and_history() {
    let rig = Rig::new();
    let s = rig.settings();
    {
        let st = rig.store.lock().unwrap();
        for i in 0..5 {
            st.insert_sample(&crate::store::Sample {
                ts: NOW - 300 + i * 60,
                rt: rt(1200 + i as u16),
                raw: None,
            })
            .unwrap();
        }
    }
    let src = r#"
        let h = history("batt_v", 3600);
        let cfg = settings();
        print(`${h.len()} ${h[4].v} ${type_of(cfg.float_voltage)} ${state().phase}`);
        notify("high", "prova", `batt ${state().batt_v}`);
    "#;
    let sc = script(src, "{}");
    let o = run(&sc.source, inputs(&rig, &s, &sc));
    assert!(o.error.is_none(), "{o:?}");
    assert!(o.log[0].starts_with("5 12.04 i64 "), "{:?}", o.log);
    assert_eq!(o.notices.len(), 1);
    assert_eq!(o.notices[0].key, "script:s");
    assert_eq!(o.notices[0].body, "batt 12.5");
    let sc = script(r#"history("niente", 60)"#, "{}");
    assert!(run(&sc.source, inputs(&rig, &s, &sc)).error.is_some());
}

#[tokio::test]
async fn script_replicates_a_rule_in_the_engine() {
    let rig = Rig::new();
    let s = rig.settings();
    let trigger = serde_json::json!({"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0, "reset": 12.4, "for_s": 60});
    let rule = serde_json::json!({"id": "bassa", "trigger": trigger,
        "actions": [{"type": "notify", "priority": "high", "title": "Batteria bassa"}]});
    let sc = serde_json::json!({"id": "bassa", "trigger": trigger,
        "source": r#"notify("high", "Batteria bassa", "")"#});
    {
        let st = rig.store.lock().unwrap();
        st.upsert_rule("bassa", &rule.to_string(), true).unwrap();
        st.upsert_script("bassa", &sc.to_string(), true).unwrap();
        st.upsert_script(
            "spento",
            &sc.to_string().replace("\"bassa\"", "\"spento\""),
            false,
        )
        .unwrap();
    }
    let mut e = Engine::default();
    e.reload(&rig.store);
    let env = rig.env(&s);
    let keys = |runs: &[crate::store::RunRow]| {
        let mut v: Vec<_> = runs
            .iter()
            .map(|r| (r.rule_id.clone(), r.decision.clone()))
            .collect();
        v.sort();
        v
    };
    assert!(e.round(&obs(1190), &[], &env, NOW).await.is_empty());
    let fired = e.round(&obs(1190), &[], &env, NOW + 60).await;
    assert_eq!(
        keys(&fired),
        vec![
            ("bassa".into(), "fire".into()),
            ("script:bassa".into(), "fire".into())
        ]
    );
    let alert = |k: &str| rig.store.lock().unwrap().open_alert(k).unwrap();
    let (r, sa) = (alert("rule:bassa").unwrap(), alert("script:bassa").unwrap());
    assert_eq!((r.title, r.priority), (sa.title, sa.priority));
    // Nella banda d'isteresi niente; oltre il rientro entrambe rientrano.
    assert!(e.round(&obs(1220), &[], &env, NOW + 120).await.is_empty());
    let back = e.round(&obs(1250), &[], &env, NOW + 180).await;
    assert_eq!(
        keys(&back),
        vec![
            ("bassa".into(), "resolve".into()),
            ("script:bassa".into(), "resolve".into())
        ]
    );
    assert!(alert("script:bassa").is_none() && alert("rule:bassa").is_none());
    let runs = rig
        .store
        .lock()
        .unwrap()
        .rule_runs("script:bassa", 10)
        .unwrap();
    assert_eq!(runs.len(), 2);
    assert!(rig
        .store
        .lock()
        .unwrap()
        .rule_runs("script:spento", 10)
        .unwrap()
        .is_empty());
    assert_eq!(rig.tx(), 0);
}

#[tokio::test]
async fn script_apply_waits_for_the_shared_turn() {
    let rig = Rig::new();
    let s = rig.settings();
    let sc = script(
        r#"apply(plan(#{type: "command", key: "backlight"}));"#,
        r#"{"may_command": true}"#,
    );
    let (env, o) = (rig.env(&s), obs(1250));
    let held = rig.gate.turn().await;
    let mut run = std::pin::pin!(super::act(&sc, &env, &o, NOW));
    assert!(tokio::time::timeout(Duration::from_secs(1), &mut run)
        .await
        .is_err());
    assert_eq!(rig.tx(), 0, "niente sul bus fuori turno");
    drop(held);
    let out = run.await;
    assert!(out[0].ok, "{out:?}");
}

#[test]
fn script_cannot_block_the_thread_outside_the_time_limit() {
    // `sleep` è una sola operazione nativa: `on_progress` non la interrompe.
    for src in ["sleep(3)", "sleep(3.0)", r#"Fn("sleep").call(3)"#] {
        let t = Instant::now();
        let r = sandbox(Instant::now() + MAX_TIME).run(src);
        assert!(r.is_err(), "{src}");
        assert!(
            t.elapsed() < Duration::from_secs(1),
            "{src}: {:?}",
            t.elapsed()
        );
    }
}

#[test]
fn script_cannot_catch_the_limits() {
    for src in [
        "try { loop {} } catch {} 1",
        "loop { try { loop {} } catch {} }",
    ] {
        assert!(
            sandbox(Instant::now() + MAX_TIME).run(src).is_err(),
            "{src}"
        );
    }
}

#[test]
fn script_memory_stays_bounded() {
    for src in [
        "let a = []; a.pad(1000000000, 0);",
        "let a = blob(1000000000);",
        r#"let s = ""; s.pad(1000000000, 'x');"#,
        "let a = [1]; loop { a += a; }",
        "let a = []; loop { a = [a]; }",
        "let m = #{}; loop { m = #{m: m}; }",
        "let a = []; loop { a = [a]; print(a); }",
    ] {
        assert!(
            sandbox(Instant::now() + MAX_TIME).run(src).is_err(),
            "{src}"
        );
    }
    // Valori condivisi (chiusure) che si contengono: errore o fine, mai un crollo del processo.
    for src in [
        "let a = []; let f = || a; a.push(a); a",
        "let m = #{}; let f = || m; m.x = m; m",
        "let a = []; let f = || a; a.push(f); f.call()",
    ] {
        let _ = sandbox(Instant::now() + MAX_TIME).run(src);
    }
}

#[tokio::test]
async fn script_history_returns_the_documented_points() {
    let rig = Rig::new();
    let s = rig.settings();
    {
        let st = rig.store.lock().unwrap();
        for i in 0..1_100 {
            st.insert_sample(&crate::store::Sample {
                ts: NOW - 33_000 + i * 30,
                rt: rt(1250),
                raw: None,
            })
            .unwrap();
        }
    }
    let sc = script(r#"print(`${history("batt_v", 86400).len()}`)"#, "{}");
    let o = run(&sc.source, inputs(&rig, &s, &sc));
    assert_eq!(o.error, None);
    assert_eq!(o.log, vec![HISTORY_MAX_POINTS.to_string()]);
}

#[tokio::test]
async fn script_without_a_reading_sees_no_value_not_zero() {
    let rig = Rig::new();
    let s = rig.settings();
    // `state()` è `()`: confrontarne un campo è un errore, non «batteria a 0 V».
    let sc = script(
        r#"print(`${state() == ()} ${history("batt_v", 60).len()}`); if state().batt_v < 12.0 { notify("bassa") }"#,
        "{}",
    );
    let o = run(
        &sc.source,
        Inputs::new(&sc, &rig.env(&s), &Obs::default(), NOW),
    );
    assert_eq!(o.log, vec!["true 0"]);
    assert!(o.error.is_some() && o.notices.is_empty(), "{o:?}");
}
