use super::*;
use crate::decode::decode_b2;
use crate::frame::Request;
use std::collections::BTreeSet;

fn hex(s: &str) -> Vec<u8> {
    s.split_whitespace()
        .map(|b| u8::from_str_radix(b, 16).unwrap())
        .collect()
}

// Frame B2 del 2026-12-08 17:08, lo stesso di decode/tests.rs.
const B2: &str = "01 b2 01 01 01 01 01 01 04 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 01 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 1c";
const DOC: &str = include_str!("../../../../docs/protocollo-ampinvt.md");

fn current() -> Settings {
    decode_b2(&hex(B2)).unwrap()
}

fn ok(key: &str, v: i64) -> Result<Write, ValidationError> {
    validate(key, v, &current(), &Limits::default())
}

/// Codici della tabella «Parametri scrivibili `D0`» del documento.
fn documented_codes() -> BTreeSet<u8> {
    let section = DOC.split("### Parametri scrivibili").nth(1).unwrap();
    let section = section.split("\n## ").next().unwrap();
    let mut codes = BTreeSet::new();
    for row in section.lines().filter(|l| l.starts_with("| `")) {
        let cell = row.split('|').nth(1).unwrap();
        let hexes: Vec<u8> = cell
            .split('`')
            .skip(1)
            .step_by(2)
            .map(|h| u8::from_str_radix(h, 16).unwrap())
            .collect();
        if cell.contains('…') {
            codes.extend(hexes[0]..=hexes[1]);
        } else {
            codes.extend(hexes);
        }
    }
    codes
}

#[test]
fn every_documented_param_has_a_row_except_forbidden() {
    let doc = documented_codes();
    assert!(
        doc.contains(&0x0A) && doc.contains(&0x11) && doc.contains(&0x2D) && doc.contains(&0x30)
    );
    let expected: BTreeSet<u8> = doc
        .into_iter()
        .filter(|c| ![0x0A, 0x11].contains(c))
        .collect();
    let have: BTreeSet<u8> = PARAMS.iter().map(|p| p.code).collect();
    assert_eq!(have, expected);
}

#[test]
fn one_row_one_param() {
    let codes: BTreeSet<u8> = PARAMS.iter().map(|p| p.code).collect();
    let keys: BTreeSet<&str> = PARAMS.iter().map(|p| p.key).collect();
    let offsets: BTreeSet<usize> = PARAMS.iter().map(|p| p.offset).collect();
    assert_eq!(
        (codes.len(), keys.len(), offsets.len()),
        (PARAMS.len(), PARAMS.len(), PARAMS.len())
    );
    let actions: BTreeSet<u8> = COMMANDS.iter().map(|c| c.action).collect();
    assert_eq!(actions, (1..=6).collect());
    assert!(COMMANDS
        .iter()
        .all(|c| Action::from_code(c.action).is_some()));
    assert_eq!(
        COMMANDS
            .iter()
            .map(|c| c.key)
            .collect::<BTreeSet<_>>()
            .len(),
        6
    );
}

#[test]
fn forbidden_codes_have_no_row() {
    assert!(lookup_code(0x0A).is_none() && lookup_code(0x11).is_none());
    let (s, l) = (current(), Limits::default());
    for c in [0x0A, 0x11] {
        assert!(matches!(
            validate_code(c, 0, &s, &l),
            Err(ValidationError::Forbidden(_))
        ));
    }
    assert_eq!(
        validate_code(0x24, 0, &s, &l),
        Err(ValidationError::UnknownCode(0x24))
    );
    assert!(matches!(
        ok("nominal_voltage", 1200),
        Err(ValidationError::UnknownKey(_))
    ));
}

#[test]
fn current_b2_values_pass_and_match_offsets() {
    let (s, l, f) = (current(), Limits::default(), hex(B2));
    for p in &PARAMS {
        let v = current_value(p.key, &s).unwrap();
        let w = validate(p.key, v, &s, &l).unwrap_or_else(|e| panic!("{}: {e}", p.key));
        assert_eq!(validate_code(p.code, v, &s, &l).unwrap(), w);
        // I byte del dato (d1-d4 allineati a destra) coincidono con quelli di B2 all'offset del registro.
        let frame = Request::Write(w).encode();
        let w_len = p.width as usize;
        assert_eq!(
            &frame[7 - w_len..7],
            &f[p.offset..p.offset + w_len],
            "{}",
            p.key
        );
        assert_eq!((frame[1], frame[2]), (0xD0, p.code));
    }
    assert_eq!(current_value("charge_voltage", &s), Some(1450));
    assert_eq!(current_value("slot2_off", &s), Some(830));
    assert_eq!(current_value("nope", &s), None);
}

#[test]
fn protocol_and_config_limits() {
    assert!(ok("charge_voltage", 1400).is_ok() && ok("charge_voltage", 1470).is_ok());
    assert!(matches!(
        ok("charge_voltage", 1399),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(matches!(
        ok("charge_voltage", 1471),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(matches!(
        ok("charge_voltage", 7000),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(matches!(
        ok("float_voltage", 1400),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(ok("float_voltage", 1350).is_ok());
    assert!(matches!(
        ok("cutoff_voltage", 1049),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(matches!(
        ok("cutoff_voltage", 1181),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(matches!(
        ok("battery_type", 4),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(ok("output_mode", 4).is_ok());
    assert!(matches!(
        ok("schedule_flags", 4),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(matches!(
        ok("dusk_on_voltage", 1000),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(matches!(
        ok("delay_on", -1),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(matches!(
        ok("slot1_on", 2400),
        Err(ValidationError::OutOfProtocol { .. })
    ));
    assert!(matches!(
        ok("slot1_on", 1860),
        Err(ValidationError::BadTime { .. })
    ));
    assert!(matches!(
        ok("slot1_on", 960),
        Err(ValidationError::BadTime { .. })
    ));
}

#[test]
fn cross_constraints() {
    // Riaggancio > stacco + 0,5 V (stacco attuale 10,50 V).
    assert!(matches!(
        ok("reconnect_voltage", 1100),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(ok("reconnect_voltage", 1101).is_ok());
    // Sovratensione > carica + 0,5 V (carica attuale 14,50 V).
    assert!(matches!(
        ok("overvoltage", 1500),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(ok("overvoltage", 1501).is_ok());
    // Stacco sotto il riaggancio corrente (12,00 V) con il margine; carica sotto la sovratensione corrente.
    let l = Limits::default();
    let mut s = current();
    s.reconnect_cv = 1120;
    assert!(matches!(
        validate("cutoff_voltage", 1070, &s, &l),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(validate("cutoff_voltage", 1069, &s, &l).is_ok());
    s.overvoltage_cv = 1520;
    assert!(matches!(
        validate("charge_voltage", 1470, &s, &l),
        Err(ValidationError::OutsideLimits { .. })
    ));
    assert!(validate("charge_voltage", 1469, &s, &l).is_ok());
    // Corrente ≤ hardware.
    assert!(ok("max_charge_current", 6000).is_ok());
    assert!(matches!(
        ok("max_charge_current", 6001),
        Err(ValidationError::OutsideLimits { .. })
    ));
    s.hw_max_ca = 3000;
    assert!(matches!(
        validate("max_charge_current", 3001, &s, &l),
        Err(ValidationError::OutsideLimits { .. })
    ));
}

#[test]
fn encoding_of_widths_and_times() {
    let enc = |k: &str, v: i64| Request::Write(ok(k, v).unwrap()).encode();
    assert_eq!(enc("charge_voltage", 1460)[3..7], [0, 0, 0x05, 0xb4]);
    assert_eq!(enc("battery_type", 3)[3..7], [0, 0, 0, 3]);
    assert_eq!(enc("slot1_on", 1830)[3..7], [1, 8, 3, 0]);
    assert_eq!(enc("slot2_on", 5)[2..7], [0x2F, 0, 0, 0, 5]);
}

#[test]
fn relevance_and_classes() {
    let mut s = current();
    let rel = |k: &str, s: &Settings| lookup(k).unwrap().relevant_if.is_none_or(|r| r.applies(s));
    assert!(!rel("slot1_on", &s) && !rel("dusk_on_voltage", &s) && rel("float_voltage", &s));
    s.output_mode = 2;
    assert!(rel("slot1_on", &s) && !rel("dusk_on_voltage", &s));
    assert!(rel("charge_voltage", &s));
    s.battery_type = 3;
    assert!(!rel("charge_voltage", &s));
    // Classi di ARCHITETTURA §6.
    let class = |k: &str| lookup(k).unwrap().class;
    assert_eq!(class("charge_voltage"), Class::Danger);
    assert_eq!(class("cutoff_voltage"), Class::Critical);
    assert_eq!(class("output_mode"), Class::Critical);
    assert_eq!(class("slot1_off"), Class::Caution);
    let cc = |k: &str| (command(k).unwrap().class, command(k).unwrap().timed_only);
    assert_eq!(cc("backlight"), (Class::Safe, false));
    assert_eq!(cc("block_charge"), (Class::Danger, true));
    assert_eq!(cc("load_off"), (Class::Critical, true));
}

#[test]
fn schema_serializes_current_values() {
    let v = schema_json(&current(), &Limits::default());
    let params = v["params"].as_array().unwrap();
    assert_eq!(params.len(), PARAMS.len());
    let cv = params
        .iter()
        .find(|p| p["key"] == "charge_voltage")
        .unwrap();
    assert_eq!(cv["current"], 1450);
    assert_eq!(cv["class"], "danger");
    assert_eq!(cv["effective_min"], 1400);
    assert_eq!(cv["effective_max"], 1470);
    assert_eq!(cv["relevant"], true);
    let slot = params.iter().find(|p| p["key"] == "slot1_on").unwrap();
    assert_eq!(slot["relevant"], false);
    assert_eq!(v["commands"].as_array().unwrap().len(), 6);
    assert_eq!(v["limits"]["float_cv"]["max"], 1390);
}

#[test]
fn with_value_round_trips_every_param() {
    let s = current();
    for p in PARAMS.iter() {
        let v = current_value(p.key, &s).unwrap();
        assert_eq!(with_value(p.key, v, &s), s, "{}", p.key);
    }
    let n = with_value("slot2_off", 2145, &s);
    assert_eq!(current_value("slot2_off", &n), Some(2145));
    assert_eq!(current_value("slot2_on", &n), current_value("slot2_on", &s));
    assert_eq!(with_value("charge_voltage", 1460, &s).charge_cv, 1460);
}

#[test]
fn extreme_codes_and_values_are_errors() {
    let (s, l) = (current(), Limits::default());
    for code in 0..=u8::MAX {
        for v in [i64::MIN, -1, i64::MAX] {
            assert!(validate_code(code, v, &s, &l).is_err(), "{code:#04x} {v}");
        }
    }
}

/// Fascia illeggibile nel frame: si vede fuori protocollo e non si può riscrivere.
#[test]
fn unreadable_slot_cannot_be_written_back() {
    let mut f = hex(B2);
    f[39] = 26;
    f[63] = crate::frame::checksum(&f[..63]);
    let s = decode_b2(&f).unwrap();
    let v = current_value("slot1_on", &s).unwrap();
    assert!(matches!(
        validate("slot1_on", v, &s, &Limits::default()),
        Err(ValidationError::OutOfProtocol { .. })
    ));
}
