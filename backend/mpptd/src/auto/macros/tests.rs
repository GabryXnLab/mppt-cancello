use super::*;

fn parse(steps: &str) -> Result<Macro, String> {
    Macro::parse(&format!(r#"{{"id": "m1", "steps": {steps}}}"#))
}

fn err(steps: &str) -> String {
    parse(steps).expect_err("doveva essere rifiutata")
}

#[test]
fn a_valid_macro_becomes_asks_and_flow() {
    let m = parse(
        r#"[{"type": "command", "key": "backlight"},
            {"type": "wait", "seconds": 5},
            {"type": "expect", "condition": {"type": "series", "series": "batt_v", "op": ">", "value": 10.0}},
            {"type": "write", "key": "delay_on", "value": 3},
            {"type": "notify", "title": "fatto"}]"#,
    )
    .unwrap();
    let (asks, flow) = m.flow();
    assert_eq!(asks.len(), 2);
    assert_eq!(flow.id, "m1");
    assert!(matches!(flow.items[0], Item::Step { index: 0 }));
    assert!(matches!(flow.items[1], Item::Wait { seconds: 5 }));
    assert!(matches!(flow.items[3], Item::Step { index: 1 }));
    assert_eq!(m.total_wait_s(), 5);
}

#[test]
fn forbidden_frames_cannot_be_written_in_a_macro() {
    // DE (velocità seriale) non ha un comando; D0 11 e D0 0A non hanno una riga nel registro.
    for key in ["model_code", "nominal_voltage", "baud", "de"] {
        let e = err(&format!(
            r#"[{{"type": "write", "key": "{key}", "value": 1}}]"#
        ));
        assert!(e.contains(key), "{e}");
    }
    assert!(err(r#"[{"type": "command", "key": "serial_speed"}]"#).contains("sconosciuto"));
    // Nessun passo `raw`: il frame grezzo non è un tipo di passo.
    assert!(err(r#"[{"type": "raw", "hex": "01 DE 00 00 00 00 00 DF"}]"#).contains("JSON"));
}

#[test]
fn structure_and_caps_are_checked() {
    assert!(err("[]").contains("steps"));
    assert!(err(r#"[{"type": "wait", "seconds": 5}]"#).contains("command"));
    let w = |s: i64| {
        format!(
            r#"[{{"type": "command", "key": "backlight"}}, {{"type": "wait", "seconds": {s}}}]"#
        )
    };
    assert!(err(&w(601)).contains("wait"));
    assert!(err(&w(0)).contains("wait"));
    assert!(parse(&w(600)).is_ok());
    let two = r#"[{"type": "command", "key": "backlight"}, {"type": "wait", "seconds": 400}, {"type": "wait", "seconds": 400}]"#;
    assert!(err(two).contains("somma"));
    assert!(
        err(r#"[{"type": "command", "key": "backlight"}, {"type": "notify", "title": " "}]"#)
            .contains("titolo")
    );
    assert!(err(r#"[{"type": "command", "key": "backlight"}, {"type": "expect", "condition": {"type": "bit", "byte": "alarms", "bit": 9}}]"#)
        .contains("bit"));
    assert!(Macro::parse(r#"{"id": "A b", "steps": []}"#).is_err());
    assert!(Macro::parse(r#"{"id": "ok", "steps": [], "x": 1}"#).is_err());
}
