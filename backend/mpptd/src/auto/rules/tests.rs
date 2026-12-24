//! Tabella sulla parte pura: soglia con isteresi e permanenza, bit, fase, assenza di dati, cron, evento,
//! condizioni, cooldown, validazione; il caso della voce: batteria che oscilla attorno a 12,0 V per un'ora.

use ampinvt::decode::{Alarms, ChargeBits, OutputBits, Realtime};
use jiff::tz::TimeZone;

use super::*;

/// 2026-12-08 12:00:00 UTC (13:00 a Roma), minuto intero.
const T0: i64 = 1_796_731_200;

fn tz() -> TimeZone {
    TimeZone::get("Europe/Rome").unwrap()
}

fn rt(batt_cv: u16, charge: u8) -> Realtime {
    Realtime {
        alarms: Alarms(0),
        charge: ChargeBits(charge),
        outputs: OutputBits(0),
        pv_dv: 180,
        batt_cv,
        charge_ca: 0,
        temp_int_dc: 200,
        temp_batt_dc: 150,
        today_wh: 0,
        total_wh: 0,
    }
}

fn obs(batt_cv: u16) -> Obs {
    Obs {
        realtime: Some(rt(batt_cv, 1)),
        sample_ts: Some(T0),
    }
}

fn rule(trigger: &str, extra: &str) -> Rule {
    Rule::parse(&format!(
        r#"{{"id": "r1", "trigger": {trigger}, "actions": [{{"type": "notify", "title": "t"}}]{extra}}}"#
    ))
    .unwrap()
}

const LOW: &str = r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0, "reset": 12.4, "for_s": 600}"#;

/// Fa girare la regola su `(secondi da T0, osservazione, eventi)` e restituisce le decisioni diverse da «niente».
fn play(r: &Rule, steps: &[(i64, Obs, Vec<String>)]) -> Vec<(i64, Decision)> {
    let mut st = RuleState::default();
    let mut out = vec![];
    for (t, o, ev) in steps {
        let (d, next) = decide(r, o, &st, T0 + t, &tz(), ev, false);
        st = next;
        if d != Decision::Nothing {
            out.push((*t, d));
        }
    }
    out
}

fn volts(series: &[(i64, u16)]) -> Vec<(i64, Obs, Vec<String>)> {
    series.iter().map(|(t, v)| (*t, obs(*v), vec![])).collect()
}

#[test]
fn rules_example_json_parses() {
    let r = Rule::parse(
        r#"{"id": "batteria-bassa", "name": "Batteria bassa",
            "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0, "reset": 12.4, "for_s": 600},
            "conditions": [{"type": "hours", "from": 0, "to": 24}],
            "actions": [{"type": "notify", "priority": "high", "title": "Batteria sotto 12,0 V"},
                        {"type": "command", "key": "backlight"}],
            "cooldown_s": 3600,
            "permissions": {"may_command": true}}"#,
    )
    .unwrap();
    assert!(r.permissions.may_command && !r.permissions.may_write);
    assert_eq!(r.notice_key(), "rule:batteria-bassa");
}

#[test]
fn rules_validation_table() {
    let bad = [
        (
            r#"{"id": "X", "trigger": {"type": "no_data", "for_s": 60}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "id",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 60}, "actions": []}"#,
            "nessuna azione",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 60}, "actions": [{"type": "macro", "name": "M x"}]}"#,
            "macro",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 60}, "actions": [{"type": "command", "key": "boh"}]}"#,
            "sconosciuto",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 60}, "actions": [{"type": "write", "key": "boh", "value": 1}]}"#,
            "sconosciuto",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0, "reset": 11.0}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "rientro",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "cron", "cron": "61 * * * *"}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "cron",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "event", "name": "boh"}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "evento",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "bit", "byte": "alarms", "bit": 8}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "bit",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 0}, "actions": [{"type": "pause", "duration_s": 1}]}"#,
            "for_s",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 9}, "actions": [{"type": "pause", "duration_s": 1}], "extra": 1}"#,
            "JSON",
        ),
        (
            r#"{"id": "a", "trigger": {"type": "no_data", "for_s": 9}, "actions": [{"type": "pause", "duration_s": 1}], "permissions": {"may_fly": true}}"#,
            "JSON",
        ),
    ];
    for (json, want) in bad {
        let e = Rule::parse(json).unwrap_err();
        assert!(e.contains(want), "{json}: {e}");
    }
}

#[test]
fn rules_threshold_needs_permanence() {
    let r = rule(LOW, "");
    // Sotto soglia solo per 9 minuti, poi sopra il rientro: niente.
    assert!(play(
        &r,
        &volts(&[(0, 1190), (540, 1190), (570, 1250), (1200, 1190)])
    )
    .is_empty());
    // 10 minuti pieni: scatta una volta, poi niente finché resta sotto.
    assert_eq!(
        play(
            &r,
            &volts(&[(0, 1190), (300, 1190), (600, 1190), (900, 1180)])
        ),
        vec![(600, Decision::Fire)]
    );
}

#[test]
fn rules_threshold_without_reset_resolves_at_threshold() {
    let r = rule(
        r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}"#,
        "",
    );
    assert_eq!(
        play(&r, &volts(&[(0, 1190), (30, 1200), (60, 1190)])),
        vec![
            (0, Decision::Fire),
            (30, Decision::Resolve),
            (60, Decision::Fire)
        ]
    );
}

#[test]
fn rules_battery_oscillating_around_threshold_fires_once() {
    let r = rule(LOW, "");
    // 11,95 ↔ 12,05 ogni 30 s per un'ora: un solo scatto dopo la permanenza, nessuna raffica.
    let mut s: Vec<(i64, u16)> = (0..120)
        .map(|i| (i * 30, if i % 2 == 0 { 1195 } else { 1205 }))
        .collect();
    // Risale a 12,3 (dentro l'isteresi): ancora niente; poi 12,5: rientro.
    s.extend([(3600, 1230), (3630, 1240), (3660, 1250), (3690, 1205)]);
    assert_eq!(
        play(&r, &volts(&s)),
        vec![(600, Decision::Fire), (3660, Decision::Resolve)]
    );
}

#[test]
fn rules_threshold_above_and_stale_data_keep_state() {
    let r = rule(
        r#"{"type": "threshold", "series": "temp_batt_c", "op": ">", "value": 40.0, "reset": 35.0}"#,
        "",
    );
    let hot = |t: i16| {
        let mut x = rt(1250, 1);
        x.temp_batt_dc = t;
        Obs {
            realtime: Some(x),
            sample_ts: Some(T0),
        }
    };
    let none = Obs::default();
    let steps = vec![
        (0, hot(410), vec![]),
        (30, none.clone(), vec![]),
        (60, hot(380), vec![]),
        (90, hot(340), vec![]),
    ];
    assert_eq!(
        play(&r, &steps),
        vec![(0, Decision::Fire), (90, Decision::Resolve)]
    );
}

#[test]
fn rules_bit_trigger() {
    let r = rule(
        r#"{"type": "bit", "byte": "charge", "bit": 6, "for_s": 60}"#,
        "",
    );
    let o = |c: u8| Obs {
        realtime: Some(rt(1250, c)),
        sample_ts: Some(T0),
    };
    let steps = vec![
        (0, o(0x41), vec![]),
        (30, o(0x41), vec![]),
        (60, o(0x41), vec![]),
        (90, o(0x01), vec![]),
    ];
    assert_eq!(
        play(&r, &steps),
        vec![(60, Decision::Fire), (90, Decision::Resolve)]
    );
}

#[test]
fn rules_phase_change() {
    let r = rule(r#"{"type": "phase", "to": "float"}"#, "");
    let o = |c: u8| Obs {
        realtime: Some(rt(1380, c)),
        sample_ts: Some(T0),
    };
    // bulk → (nessuna lettura) → float → float → bulk → float
    let steps = vec![
        (0, o(0x01), vec![]),
        (30, Obs::default(), vec![]),
        (60, o(0x09), vec![]),
        (90, o(0x09), vec![]),
        (120, o(0x01), vec![]),
        (150, o(0x09), vec![]),
    ];
    assert_eq!(
        play(&r, &steps),
        vec![(60, Decision::Fire), (150, Decision::Fire)]
    );
}

#[test]
fn rules_no_data() {
    let r = rule(r#"{"type": "no_data", "for_s": 600}"#, "");
    let at = |t: Option<i64>| Obs {
        realtime: None,
        sample_ts: t.map(|x| T0 + x),
    };
    let steps = vec![
        (0, at(Some(0)), vec![]),
        (599, at(Some(0)), vec![]),
        (600, at(Some(0)), vec![]),
        (700, at(Some(0)), vec![]),
        (730, at(Some(720)), vec![]),
    ];
    assert_eq!(
        play(&r, &steps),
        vec![(600, Decision::Fire), (730, Decision::Resolve)]
    );
    // Mai un campione dall'avvio: la permanenza parte dal primo giro.
    let steps = vec![
        (0, at(None), vec![]),
        (599, at(None), vec![]),
        (600, at(None), vec![]),
    ];
    assert_eq!(play(&r, &steps), vec![(600, Decision::Fire)]);
}

#[test]
fn rules_cron_in_local_time_once_per_minute() {
    // 13:00 a Roma = T0 (12:00 UTC).
    let r = rule(r#"{"type": "cron", "cron": "0 13 * * *"}"#, "");
    let steps: Vec<_> = [0, 1, 30, 59, 60, 3600 * 24]
        .iter()
        .map(|t| (*t, Obs::default(), vec![]))
        .collect();
    assert_eq!(
        play(&r, &steps),
        vec![(0, Decision::Fire), (86_400, Decision::Fire)]
    );
    let utc = rule(r#"{"type": "cron", "cron": "0 12 * * *"}"#, "");
    assert!(play(&utc, &[(0, Obs::default(), vec![])]).is_empty());
}

#[test]
fn rules_event_exact_and_prefix() {
    let ev = |n: &str| vec![n.to_owned()];
    let exact = rule(r#"{"type": "event", "name": "link.disconnected"}"#, "");
    let prefix = rule(r#"{"type": "event", "name": "link.*"}"#, "");
    let steps = vec![
        (0, Obs::default(), ev("link.connected")),
        (10, Obs::default(), ev("settings.external")),
        (20, Obs::default(), ev("link.disconnected")),
        (30, Obs::default(), vec![]),
    ];
    assert_eq!(play(&exact, &steps), vec![(20, Decision::Fire)]);
    assert_eq!(
        play(&prefix, &steps),
        vec![(0, Decision::Fire), (20, Decision::Fire)]
    );
}

#[test]
fn rules_disconnect_resolves_on_reconnect_with_open_episode() {
    let names = |v: &[LinkEvent]| v.iter().map(|e| e.name().to_owned()).collect::<Vec<_>>();
    let conn = names(&[LinkEvent::Connected]);
    let flap = names(&[LinkEvent::Disconnected, LinkEvent::Connected]);
    let ev_rule =
        |name: &str, extra: &str| rule(&format!(r#"{{"type": "event", "name": "{name}"}}"#), extra);
    // Cooldown in corso e condizione che non vale mai: il rientro non ne dipende.
    let lost = ev_rule(
        LinkEvent::Disconnected.name(),
        r#", "cooldown_s": 900, "conditions": [{"type": "hours", "from": 0, "to": 0}]"#,
    );
    let st = RuleState {
        last_fired: Some(T0 - 10),
        ..RuleState::default()
    };
    let at =
        |r: &Rule, ev: &[String], open: bool| decide(r, &Obs::default(), &st, T0, &tz(), ev, open);
    let (d, next) = at(&lost, &conn, true);
    assert_eq!((d, &next), (Decision::Resolve, &st));
    assert_eq!(at(&lost, &conn, false).0, Decision::Nothing);
    assert_eq!(at(&lost, &[], true).0, Decision::Nothing);
    let plain = ev_rule(LinkEvent::Disconnected.name(), "");
    assert_eq!(
        decide(
            &plain,
            &Obs::default(),
            &RuleState::default(),
            T0,
            &tz(),
            &flap,
            true
        )
        .0,
        Decision::Fire
    );
    // Solo il trigger esatto: `link.*` scatta al ritorno, un altro evento non rientra.
    assert_eq!(at(&ev_rule("link.*", ""), &conn, true).0, Decision::Fire);
    assert_eq!(
        at(&ev_rule("settings.external", ""), &conn, true).0,
        Decision::Nothing
    );
}

#[test]
fn rules_conditions_gate_firing() {
    // Soglia senza permanenza, ma solo di notte (fase night) e fra le 12 e le 14 locali.
    let r = rule(
        r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}"#,
        r#", "conditions": [{"type": "phase", "phases": ["night"]}, {"type": "hours", "from": 12, "to": 14}]"#,
    );
    let o = |c: u8| Obs {
        realtime: Some(rt(1190, c)),
        sample_ts: Some(T0),
    };
    // In carica (bulk): le condizioni non valgono; poi notte: scatta.
    assert_eq!(
        play(&r, &[(0, o(0x01), vec![]), (30, o(0x00), vec![])]),
        vec![(30, Decision::Fire)]
    );
    // Alle 15 locali la condizione oraria non vale.
    assert!(play(&r, &[(7200, o(0x00), vec![])]).is_empty());
    // Ore che attraversano la mezzanotte: 22-6 non comprende le 13.
    let night = rule(
        r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}"#,
        r#", "conditions": [{"type": "hours", "from": 22, "to": 6}]"#,
    );
    assert!(play(&night, &[(0, o(0x00), vec![])]).is_empty());
    assert_eq!(play(&night, &[(10 * 3600, o(0x00), vec![])]).len(), 1);
}

#[test]
fn rules_cooldown_holds_once_then_fires() {
    let r = rule(
        r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}"#,
        r#", "cooldown_s": 600"#,
    );
    // Scatta, rientra, ricade dentro il cooldown: una sola «trattenuta», poi scatta a cooldown finito.
    assert_eq!(
        play(
            &r,
            &volts(&[(0, 1190), (30, 1210), (60, 1190), (90, 1190), (600, 1190)])
        ),
        vec![
            (0, Decision::Fire),
            (30, Decision::Resolve),
            (60, Decision::Held),
            (600, Decision::Fire)
        ]
    );
    // Impulsi nel cooldown: ognuno trattenuto.
    let ev = rule(
        r#"{"type": "event", "name": "action.*"}"#,
        r#", "cooldown_s": 600"#,
    );
    let e = || vec!["action.failed".to_owned()];
    assert_eq!(
        play(
            &ev,
            &[
                (0, Obs::default(), e()),
                (10, Obs::default(), e()),
                (700, Obs::default(), e())
            ]
        ),
        vec![
            (0, Decision::Fire),
            (10, Decision::Held),
            (700, Decision::Fire)
        ]
    );
}

#[test]
fn rules_permanence_does_not_count_time_without_data() {
    let r = rule(LOW, "");
    let none = Obs::default();
    // Un campione basso, un'ora senza dati, un altro campione basso: la permanenza riparte.
    let steps = vec![
        (0, obs(1190), vec![]),
        (90, none.clone(), vec![]),
        (3600, obs(1190), vec![]),
        (4200, obs(1190), vec![]),
    ];
    assert_eq!(play(&r, &steps), vec![(4200, Decision::Fire)]);
    // Un buco breve (collegamento che salta) non azzera l'attesa.
    let steps = vec![
        (0, obs(1190), vec![]),
        (120, none.clone(), vec![]),
        (180, none, vec![]),
        (240, obs(1190), vec![]),
        (600, obs(1190), vec![]),
    ];
    assert_eq!(play(&r, &steps), vec![(600, Decision::Fire)]);
}

#[test]
fn rules_edited_trigger_restarts_the_permanence() {
    let old = rule(LOW, "");
    let new = rule(&LOW.replace("12.0", "11.5"), "");
    let step = |r: &Rule, st: &RuleState, t: i64, v: u16| {
        decide(r, &obs(v), st, T0 + t, &tz(), &[], false)
    };
    let (_, st) = step(&old, &RuleState::default(), 0, 1190);
    // Modificata mentre aspettava: i 600 s della vecchia soglia non valgono per la nuova.
    let (d, st) = step(&new, &st, 600, 1140);
    assert_eq!(d, Decision::Nothing);
    assert_eq!(step(&new, &st, 1200, 1140).0, Decision::Fire);
}

#[test]
fn rules_pause_duration_is_bounded() {
    let json = |d: i64| {
        format!(
            r#"{{"id": "a", "trigger": {{"type": "no_data", "for_s": 9}}, "actions": [{{"type": "pause", "duration_s": {d}}}]}}"#
        )
    };
    assert!(Rule::parse(&json(31_536_000)).is_ok());
    // `now + duration_s` non deve traboccare: una pausa nel passato non ferma nulla.
    assert!(Rule::parse(&json(i64::MAX)).unwrap_err().contains("pause"));
}

#[test]
fn rules_without_a_reading_nothing_compares_as_zero() {
    let r = rule(
        r#"{"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0}"#,
        "",
    );
    assert!(play(&r, &[(0, Obs::default(), vec![])]).is_empty());
    let c = Condition::Series {
        series: Series::BattV,
        op: Op::Lt,
        value: 12.0,
    };
    assert!(!c.holds(None, T0, &tz()));
}
