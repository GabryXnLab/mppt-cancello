use ampinvt::registry::{effective_range, lookup, Class, Limits};
use ampinvt::sim::SimRegulator;

use super::*;
use crate::auth::Role;

pub fn settings() -> Settings {
    SimRegulator::new().settings()
}

/// Un valore valido diverso dall'attuale per `key`.
pub fn valid_value(key: &str, s: &Settings) -> i64 {
    let p = lookup(key).unwrap();
    let (lo, hi) = effective_range(p, s, &Limits::default());
    let cur = registry::current_value(key, s).unwrap();
    (lo..=hi)
        .step_by(p.step as usize)
        .find(|v| *v != cur)
        .unwrap()
}

pub fn ctx<'a>(s: &'a Settings, l: &'a Limits) -> Ctx<'a> {
    Ctx {
        settings: s,
        limits: l,
        actor: "admin-sub",
        now: 1000,
    }
}

fn cmd(key: &str, d: Option<i64>) -> Ask {
    Ask::Command {
        key: key.into(),
        duration_s: d,
    }
}

#[test]
fn one_request_per_class() {
    let (s, l) = (settings(), Limits::default());
    let c = ctx(&s, &l);
    let safe = plan(&[cmd("backlight", None)], &c).unwrap();
    assert_eq!(
        (safe.class, safe.requires.role, safe.requires.confirm),
        (Class::Safe, Role::Operator, false)
    );
    assert_eq!(safe.steps[0].frame, [0x01, 0xC0, 0x06, 0, 0, 0, 0, 0xC7]);
    assert_eq!(
        safe.steps[0].verify,
        Verify::Realtime {
            action: Action::Backlight
        }
    );
    assert!(safe.phrase.is_none());

    let caution = plan(
        &[Ask::Clock {
            year: 26,
            month: 12,
            day: 8,
            hour: 20,
            minute: 5,
        }],
        &c,
    )
    .unwrap();
    assert_eq!(
        (
            caution.class,
            caution.requires.confirm,
            caution.requires.phrase
        ),
        (Class::Caution, true, false)
    );
    assert_eq!(caution.steps[0].verify, Verify::None);

    let v = valid_value("charge_voltage", &s);
    let danger = plan(
        &[Ask::Write {
            key: "charge_voltage".into(),
            value: v,
        }],
        &c,
    )
    .unwrap();
    assert_eq!(danger.class, Class::Danger);
    assert!(danger.requires.phrase && danger.requires.recent && !danger.requires.aal2);
    assert_eq!(danger.steps[0].before, Some(i64::from(s.charge_cv)));
    assert_eq!(danger.steps[0].after, Some(v));
    assert_eq!(danger.steps[0].frame[1], ampinvt::frame::WRITE_CMD);
    assert!(danger.phrase.as_ref().unwrap().contains(&danger.id[..6]));

    let critical = plan(&[cmd("backlight", None), cmd("load_off", Some(600))], &c).unwrap();
    assert_eq!(
        (
            critical.class,
            critical.requires.role,
            critical.requires.aal2
        ),
        (Class::Critical, Role::Admin, true)
    );
    assert_eq!(critical.steps.len(), 2);
    assert_eq!(critical.expires, 1000 + PLAN_TTL_S);
}

#[test]
fn invalid_requests_refused_with_reason() {
    let (s, l) = (settings(), Limits::default());
    let c = ctx(&s, &l);
    let code = |a: &[Ask]| plan(a, &c).unwrap_err().code;
    assert_eq!(code(&[]), "empty");
    assert_eq!(code(&[cmd("self_destruct", None)]), "unknown");
    assert_eq!(code(&[cmd("load_off", None)]), "timed_only");
    assert_eq!(code(&[cmd("backlight", Some(10))]), "not_timed");
    assert_eq!(
        code(&[Ask::Write {
            key: "nominal_voltage".into(),
            value: 1200
        }]),
        "unknown"
    );
    // Fuori dai limiti della batteria in configurazione (carica oltre 14,7 V).
    let e = plan(
        &[Ask::Write {
            key: "charge_voltage".into(),
            value: 1500,
        }],
        &c,
    )
    .unwrap_err();
    assert_eq!(e.code, "limits");
    assert!(e.detail.contains("charge_voltage"));
    assert_eq!(
        code(&[Ask::Clock {
            year: 26,
            month: 13,
            day: 1,
            hour: 0,
            minute: 0
        }]),
        "limits"
    );
    // Console di frame: DE e D0 0A rifiutati dal codec, checksum sbagliato.
    let raw = |b: [u8; 7]| {
        let mut v = b.to_vec();
        v.push(ampinvt::frame::checksum(&b));
        Ask::Raw { bytes: v }
    };
    assert_eq!(code(&[raw([1, 0xDE, 1, 0, 0, 0, 0])]), "forbidden");
    assert_eq!(code(&[raw([1, 0xD0, 0x0A, 0, 0, 0x04, 0xB0])]), "forbidden");
    assert_eq!(
        code(&[Ask::Raw {
            bytes: vec![1, 0xB3, 1, 0, 0, 0, 0, 0]
        }]),
        "forbidden"
    );
    let ok = plan(&[raw([1, 0xB1, 1, 0, 0, 0, 0])], &c).unwrap();
    assert_eq!(ok.class, Class::Critical);
    // Un passo cattivo rifiuta tutto il piano.
    assert_eq!(
        code(&[cmd("backlight", None), cmd("nulla", None)]),
        "unknown"
    );
}

#[test]
fn plan_bound_to_actor_settings_and_time() {
    let (s, l) = (settings(), Limits::default());
    let p = plan(&[cmd("backlight", None)], &ctx(&s, &l)).unwrap();
    p.still_valid("admin-sub", &s, 1000 + PLAN_TTL_S - 1)
        .unwrap();
    assert_eq!(
        p.still_valid("admin-sub", &s, 1000 + PLAN_TTL_S)
            .unwrap_err()
            .code,
        "expired"
    );
    assert_eq!(p.still_valid("altro", &s, 1001).unwrap_err().code, "actor");
    let mut changed = s;
    changed.float_cv += 10;
    assert_eq!(
        p.still_valid("admin-sub", &changed, 1001).unwrap_err().code,
        "settings_changed"
    );
    let q = plan(&[cmd("backlight", None)], &ctx(&s, &l)).unwrap();
    assert_ne!(p.id, q.id);
}

#[test]
fn warnings_for_no_op_and_irrelevant_writes() {
    let (s, l) = (settings(), Limits::default());
    let cur = i64::from(s.float_cv);
    let p = plan(
        &[Ask::Write {
            key: "float_voltage".into(),
            value: cur,
        }],
        &ctx(&s, &l),
    )
    .unwrap();
    assert!(
        p.warnings.iter().any(|w| w.contains("non cambia")),
        "{:?}",
        p.warnings
    );
}
