use ampinvt::sim::SimRegulator;

use super::*;
use crate::control::plan::{plan, Ctx};

fn vals(v: &[(&str, i64)]) -> Values {
    v.iter().map(|(k, x)| ((*k).to_owned(), *x)).collect()
}

fn ctx<'a>(s: &'a Settings, l: &'a Limits) -> Ctx<'a> {
    Ctx {
        settings: s,
        limits: l,
        actor: "op",
        now: 1000,
    }
}

#[test]
fn baseline_is_the_2026_12_08_reading() {
    let b = baseline();
    assert_eq!(b.len(), PARAMS.len());
    assert_eq!(b["charge_voltage"], 1450);
    assert_eq!(b["float_voltage"], 1380);
    assert_eq!(b["cutoff_voltage"], 1050);
    assert_eq!(b["reconnect_voltage"], 1200);
    assert_eq!(b["overvoltage"], 1600);
    assert_eq!(b["max_charge_current"], 6000);
    assert_eq!((b["battery_type"], b["output_mode"]), (1, 1));
    assert_eq!((b["slot1_on"], b["slot2_off"]), (1800, 830));
    assert!(validate(&b).is_ok());
    // identico allo stato del simulatore: nessuna differenza, nessun piano
    let s = SimRegulator::new().settings();
    assert!(diff(&b, &s).is_empty());
    assert_eq!(asks(&b, &s, &Limits::default()).unwrap_err().code, "empty");
}

#[test]
fn model_code_and_nominal_voltage_are_never_representable() {
    for k in ["model_code", "nominal_voltage", "nominal_cv"] {
        assert!(validate(&vals(&[(k, 1)])).is_err(), "{k}");
    }
    assert!(validate(&vals(&[("0x11", 1)])).is_err());
    assert!(validate(&vals(&[])).is_err());
    assert!(validate(&vals(&[("float_voltage", 99_999)])).is_err());
    assert!(validate(&vals(&[("slot1_on", 2561)])).is_err());
    assert!(validate(&vals(&[("battery_type", 9)])).is_err());
    assert!(validate(&vals(&[("float_voltage", 1370), ("delay_on", 5)])).is_ok());
    // nessun passo di un piano di profilo può essere D0 11 o D0 0A
    let (s, l) = (SimRegulator::new().settings(), Limits::default());
    let p = plan(
        &asks(&vals(&[("float_voltage", 1370)]), &s, &l).unwrap(),
        &ctx(&s, &l),
    )
    .unwrap();
    assert!(p
        .steps
        .iter()
        .all(|st| !matches!(st.frame[1..3], [0xD0, 0x11] | [0xD0, 0x0A] | [0xDE, _])));
}

#[test]
fn plan_has_only_the_differences_in_a_valid_order() {
    let (s, l) = (SimRegulator::new().settings(), Limits::default());
    let target = vals(&[
        ("float_voltage", 1380), // uguale: saltata
        ("delay_on", 5),
        ("charge_voltage", 1465),
        ("overvoltage", 1650), // carica 1465 + margine < 1600: nessun vincolo di ordine
    ]);
    let a = asks(&target, &s, &l).unwrap();
    let p = plan(&a, &ctx(&s, &l)).unwrap();
    let keys: Vec<_> = p.steps.iter().map(|x| x.key.as_str()).collect();
    assert_eq!(keys.len(), 3);
    assert!(!keys.contains(&"float_voltage"));
    assert_eq!(
        p.steps.iter().find(|x| x.key == "delay_on").unwrap().before,
        Some(1)
    );
    assert_eq!(p.class, Class::Danger);
}

#[test]
fn order_resolves_cross_constraints_both_ways() {
    let l = Limits::default();
    // la sovratensione scende sotto carica + margine solo dopo aver abbassato la carica
    let s = SimRegulator::new().settings();
    let down = vals(&[("charge_voltage", 1400), ("overvoltage", 1460)]);
    let a = asks(&down, &s, &l).unwrap();
    let p = plan(&a, &ctx(&s, &l)).unwrap();
    assert_eq!(p.steps[0].key, "charge_voltage");
    assert_eq!(p.steps[1].key, "overvoltage");
    // e viceversa: prima la sovratensione sale, poi la carica
    let mut hi = s;
    hi.overvoltage_cv = 1460;
    hi.charge_cv = 1400;
    let up = vals(&[("overvoltage", 1600), ("charge_voltage", 1450)]);
    let p = plan(&asks(&up, &hi, &l).unwrap(), &ctx(&hi, &l)).unwrap();
    assert_eq!(p.steps[0].key, "overvoltage");
    // un profilo impossibile resta rifiutato dal piano, con il parametro
    let bad = vals(&[("charge_voltage", 1470), ("overvoltage", 1480)]);
    let r = plan(&asks(&bad, &s, &l).unwrap(), &ctx(&s, &l)).unwrap_err();
    assert_eq!(r.code, "limits");
}

#[test]
fn plan_class_is_the_highest_step() {
    let (s, l) = (SimRegulator::new().settings(), Limits::default());
    let p = plan(
        &asks(&vals(&[("delay_on", 5), ("output_mode", 0)]), &s, &l).unwrap(),
        &ctx(&s, &l),
    )
    .unwrap();
    assert_eq!(p.class, Class::Critical);
    assert_eq!(p.requires.role, crate::auth::Role::Admin);
}

#[test]
fn valid_ids() {
    assert!(valid_id("baseline") && valid_id("inverno-2") && valid_id("a"));
    assert!(!valid_id("") && !valid_id("Inv") && !valid_id("a/b") && !valid_id(&"a".repeat(41)));
}
