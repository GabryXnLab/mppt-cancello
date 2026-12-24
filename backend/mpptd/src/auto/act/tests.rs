//! Col simulatore su un `duplex` (nessuna rete, nessuna porta): una regola con `may_command` che manda `backlight`
//! lascia in `actions` una riga `rule:<id>`/`automation`; senza permesso è rifiutata senza nulla sul bus. Più guardie
//! (bilancio, pausa), permessi del carico e un giro completo del motore con la storia in `rule_runs`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ampinvt::decode::Settings;
use ampinvt::sim::SimRegulator;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::auto::engine::Engine;
use crate::auto::macros::Macro;
use crate::auto::rules::{Obs, Rule};
use crate::control::gate::Gate;
use crate::control::guard::LinkPower;
use crate::link::bus::{spawn, BusConfig, Direction};
use crate::link::state::LinkEvent;
use crate::store::Store;

const NOW: i64 = 1_796_731_200;

struct Rig {
    sim: Arc<Mutex<SimRegulator>>,
    bus: BusHandle,
    store: SharedStore,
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
        Self {
            sim,
            bus,
            store: Arc::new(Mutex::new(Store::open_in_memory().unwrap())),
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
            notifier: None,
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

fn rule(actions: &str, perms: &str) -> Rule {
    Rule::parse(&format!(
        r#"{{"id": "luce", "trigger": {{"type": "event", "name": "link.connected"}},
            "actions": {actions}, "permissions": {perms}}}"#
    ))
    .unwrap()
}

const BACKLIGHT: &str = r#"[{"type": "command", "key": "backlight"}]"#;

#[tokio::test]
async fn rules_command_with_permission_runs_as_rule_actor() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(BACKLIGHT, r#"{"may_command": true}"#);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert_eq!(out.len(), 1);
    assert!(out[0].ok, "{out:?}");
    let rows = rig.store.lock().unwrap().actions(10).unwrap();
    assert_eq!(rows.len(), 1);
    let a = &rows[0];
    assert_eq!(
        (
            a.actor.as_str(),
            a.origin.as_str(),
            a.key.as_str(),
            a.state.as_str()
        ),
        ("rule:luce", "automation", "backlight", "applied")
    );
    assert_eq!(out[0].action_ids, vec![a.id]);
}

#[tokio::test]
async fn rules_command_without_permission_is_refused_off_the_bus() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(BACKLIGHT, "{}");
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(!out[0].ok);
    assert!(out[0].detail.contains("may_command"), "{out:?}");
    assert_eq!(rig.tx(), 0, "niente sul bus");
    assert!(rig.store.lock().unwrap().actions(10).unwrap().is_empty());

    // Scrittura senza `may_write`, anche con `may_command`.
    let float = i64::from(s.float_cv) - 10;
    let w = rule(
        &format!(r#"[{{"type": "write", "key": "float_voltage", "value": {float}}}]"#),
        r#"{"may_command": true}"#,
    );
    let out = act(&w, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("may_write"), "{out:?}");
    assert_eq!(rig.tx(), 0);
}

#[tokio::test]
async fn rules_load_needs_may_touch_load_then_interlock() {
    let mut rig = Rig::new();
    let s = rig.settings();
    let load = r#"[{"type": "command", "key": "load_off", "duration_s": 60}]"#;
    let out = act(
        &rule(load, r#"{"may_command": true}"#),
        Decision::Fire,
        &rig.env(&s),
        NOW,
    )
    .await;
    assert!(out[0].detail.contains("may_touch_load"), "{out:?}");
    // Col permesso decide l'interblocco di sito (link_power sconosciuto).
    let all = r#"{"may_command": true, "may_touch_load": true}"#;
    let out = act(&rule(load, all), Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("interlock"), "{out:?}");
    rig.site.link_power = LinkPower::Battery;
    let out = act(&rule(load, all), Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("allow_load_control"), "{out:?}");
    assert_eq!(rig.tx(), 0);
}

#[tokio::test]
async fn rules_daily_budget_and_pause_are_guarded() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(BACKLIGHT, r#"{"may_command": true}"#);
    for i in 0..3 {
        let out = act(&r, Decision::Fire, &rig.env(&s), NOW + i).await;
        assert!(out[0].ok, "{out:?}");
    }
    let sent = rig.tx();
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW + 10).await;
    assert!(out[0].detail.contains("budget"), "{out:?}");
    assert_eq!(rig.tx(), sent);

    // Pausa: un'altra regola la chiede, i comandi si fermano fino alla scadenza.
    let rig = Rig::new();
    let p = rule(r#"[{"type": "pause", "duration_s": 300}]"#, "{}");
    assert!(act(&p, Decision::Fire, &rig.env(&s), NOW).await[0].ok);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW + 10).await;
    assert!(out[0].detail.contains("paused"), "{out:?}");
    assert!(act(&r, Decision::Fire, &rig.env(&s), NOW + 300).await[0].ok);
}

#[tokio::test]
async fn rules_engine_round_writes_runs_and_never_retries() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(BACKLIGHT, r#"{"may_command": true}"#);
    rig.store
        .lock()
        .unwrap()
        .upsert_rule(&r.id, &serde_json::to_string(&r).unwrap(), true)
        .unwrap();
    let mut e = Engine::default();
    e.reload(&rig.store);
    rig.sim.lock().unwrap().inject(ampinvt::sim::Fault::Silence);
    let ev = vec!["link.connected".to_owned()];
    let runs = e.round(&Obs::default(), &ev, &rig.env(&s), NOW).await;
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].decision, "fire");
    assert!(runs[0].detail.contains("ko"), "{runs:?}");
    // Un solo invio del comando: nessun secondo tentativo, né al giro successivo senza evento.
    let backlight = ampinvt::frame::Request::Command(ampinvt::frame::Action::Backlight).encode();
    let sends = || {
        rig.bus
            .frames()
            .iter()
            .filter(|f| f.dir == Direction::Tx && f.bytes == backlight)
            .count()
    };
    assert_eq!(sends(), 1);
    assert!(e
        .round(&Obs::default(), &[], &rig.env(&s), NOW + 1)
        .await
        .is_empty());
    assert_eq!(sends(), 1);
    let stored = rig.store.lock().unwrap().rule_runs("luce", 10).unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].action_ids, runs[0].action_ids);
    assert_eq!(stored[0].action_ids.len(), 1);
}

fn put_macro(rig: &Rig, steps: &str, enabled: bool) {
    let json = format!(r#"{{"id": "m", "steps": {steps}}}"#);
    Macro::parse(&json).unwrap();
    rig.store
        .lock()
        .unwrap()
        .upsert_macro("m", &json, enabled)
        .unwrap();
}

const MACRO_RULE: &str = r#"[{"type": "macro", "name": "m"}]"#;
const MACRO_STEPS: &str = r#"[{"type": "command", "key": "backlight"}, {"type": "wait", "seconds": 1}, {"type": "write", "key": "delay_on", "value": 9}]"#;

#[tokio::test]
async fn rules_macro_runs_as_one_plan_with_the_rule_permissions() {
    let rig = Rig::new();
    let s = rig.settings();
    put_macro(&rig, MACRO_STEPS, true);
    // Senza `may_write` la scrittura della macro rifiuta tutto il piano prima di toccare il bus.
    let r = rule(MACRO_RULE, r#"{"may_command": true}"#);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(!out[0].ok && out[0].detail.contains("may_write"), "{out:?}");
    assert_eq!(rig.tx(), 0);
    let r = rule(MACRO_RULE, r#"{"may_command": true, "may_write": true}"#);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].ok, "{out:?}");
    assert_eq!(out[0].action_ids.len(), 2);
    let rows = rig.store.lock().unwrap().actions(10).unwrap();
    assert!(rows
        .iter()
        .all(|a| a.actor == "rule:luce" && a.origin == "automation"));
    assert_eq!(rows[0].plan_id, rows[1].plan_id);
}

#[tokio::test]
async fn rules_macro_must_exist_be_on_and_not_wait_long() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(MACRO_RULE, r#"{"may_command": true, "may_write": true}"#);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("inesistente"), "{out:?}");
    put_macro(&rig, MACRO_STEPS, false);
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("spenta"), "{out:?}");
    put_macro(
        &rig,
        r#"[{"type": "command", "key": "backlight"}, {"type": "wait", "seconds": 61}]"#,
        true,
    );
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("attese"), "{out:?}");
    assert_eq!(rig.tx(), 0);
}

/// Regola e script con trigger `link.disconnected`: rientrano entrambi al `link.connected` successivo, con le stesse
/// condizioni; un secondo ritorno senza episodio aperto non scrive niente.
#[tokio::test]
async fn disconnect_event_resolves_on_reconnect() {
    let rig = Rig::new();
    let s = rig.settings();
    let trigger = serde_json::json!({"type": "event", "name": LinkEvent::Disconnected.name()});
    let r = serde_json::json!({"id": "perso", "trigger": trigger,
        "actions": [{"type": "notify", "priority": "high", "title": "Collegamento perso"}]});
    let sc = serde_json::json!({"id": "perso", "trigger": trigger,
        "source": r#"notify("high", "Collegamento perso", "")"#});
    {
        let st = rig.store.lock().unwrap();
        st.upsert_rule("perso", &r.to_string(), true).unwrap();
        st.upsert_script("perso", &sc.to_string(), true).unwrap();
    }
    let mut e = Engine::default();
    e.reload(&rig.store);
    let notifier =
        Arc::new(crate::notify::Notifier::new(rig.store.clone(), Default::default()).unwrap());
    let mut env = rig.env(&s);
    env.notifier = Some(&notifier);
    let obs = Obs::default();
    let disc = vec![LinkEvent::Disconnected.name().to_owned()];
    let conn = vec![LinkEvent::Connected.name().to_owned()];
    let keys = |runs: &[crate::store::RunRow]| {
        let mut v: Vec<_> = runs
            .iter()
            .map(|r| (r.rule_id.clone(), r.decision.clone()))
            .collect();
        v.sort();
        v
    };
    let both = |d: &str| {
        vec![
            ("perso".to_owned(), d.to_owned()),
            ("script:perso".to_owned(), d.to_owned()),
        ]
    };
    let open = |k: &str| rig.store.lock().unwrap().open_alert(k).unwrap().is_some();

    assert_eq!(keys(&e.round(&obs, &disc, &env, NOW).await), both("fire"));
    assert!(open("rule:perso") && open("script:perso"));
    assert_eq!(
        keys(&e.round(&obs, &conn, &env, NOW + 30).await),
        both("resolve")
    );
    assert!(!open("rule:perso") && !open("script:perso"));
    assert!(e.round(&obs, &conn, &env, NOW + 60).await.is_empty());
    assert_eq!(rig.tx(), 0);
}

#[tokio::test]
async fn rules_pause_never_shortens_an_existing_pause() {
    let rig = Rig::new();
    let s = rig.settings();
    rig.store
        .lock()
        .unwrap()
        .kv_set(PAUSED_UNTIL, &PAUSE_FOREVER.to_string())
        .unwrap();
    let p = rule(r#"[{"type": "pause", "duration_s": 300}]"#, "{}");
    assert!(act(&p, Decision::Fire, &rig.env(&s), NOW).await[0].ok);
    let until = rig.store.lock().unwrap().kv_get(PAUSED_UNTIL).unwrap();
    assert_eq!(until, Some(PAUSE_FOREVER.to_string()));
}

#[tokio::test]
async fn rules_command_waits_for_the_shared_turn() {
    let rig = Rig::new();
    let s = rig.settings();
    let r = rule(BACKLIGHT, r#"{"may_command": true}"#);
    let env = rig.env(&s);
    let held = rig.gate.turn().await;
    let mut run = std::pin::pin!(act(&r, Decision::Fire, &env, NOW));
    assert!(tokio::time::timeout(Duration::from_millis(200), &mut run)
        .await
        .is_err());
    assert_eq!(rig.tx(), 0, "niente sul bus fuori turno");
    drop(held);
    assert!(run.await[0].ok);
}

#[tokio::test]
async fn rules_macro_already_running_is_not_started_again() {
    let rig = Rig::new();
    let s = rig.settings();
    let m = r#"{"id": "luci", "steps": [{"type": "command", "key": "backlight"}]}"#;
    rig.store
        .lock()
        .unwrap()
        .upsert_macro("luci", m, true)
        .unwrap();
    let r = rule(
        r#"[{"type": "macro", "name": "luci"}]"#,
        r#"{"may_command": true}"#,
    );
    let running = rig.gate.begin_macro("luci").unwrap();
    let out = act(&r, Decision::Fire, &rig.env(&s), NOW).await;
    assert!(out[0].detail.contains("già in corso"), "{out:?}");
    assert_eq!(rig.tx(), 0);
    drop(running);
    assert!(act(&r, Decision::Fire, &rig.env(&s), NOW).await[0].ok);
}

#[tokio::test]
async fn rules_oscillating_command_is_bounded_by_the_daily_budget() {
    // Senza `reset` né cooldown e con la batteria che balla sulla soglia: il bilancio delle automazioni ferma a 3.
    let rig = Rig::new();
    let s = rig.settings();
    let r = Rule::parse(&format!(
        r#"{{"id": "balla", "trigger": {{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}},
            "actions": {BACKLIGHT}, "permissions": {{"may_command": true}}}}"#
    ))
    .unwrap();
    let mut st = crate::auto::rules::RuleState::default();
    let mut ok = 0;
    for i in 0..20 {
        let o = Obs {
            realtime: Some(ampinvt::decode::Realtime {
                alarms: ampinvt::decode::Alarms(0),
                charge: ampinvt::decode::ChargeBits(0),
                outputs: ampinvt::decode::OutputBits(0),
                pv_dv: 0,
                batt_cv: if i % 2 == 0 { 1190 } else { 1210 },
                charge_ca: 0,
                temp_int_dc: 200,
                temp_batt_dc: 150,
                today_wh: 0,
                total_wh: 0,
            }),
            sample_ts: Some(NOW + i),
        };
        let (d, next) = crate::auto::rules::decide(&r, &o, &st, NOW + i, &rig.tz, &[], false);
        st = next;
        ok += act(&r, d, &rig.env(&s), NOW + i)
            .await
            .iter()
            .filter(|x| x.ok)
            .count();
    }
    assert_eq!(ok, 3);
}
