use ampinvt::registry::Limits;

use super::*;
use crate::auth::{Identity, Role};
use crate::control::plan::tests::{ctx, settings, valid_value};
use crate::control::plan::{plan, Ask};

const NOW: i64 = 1000;

fn user(role: Role, iat: i64, aal: &str) -> Principal {
    Principal {
        identity: Identity::User {
            sub: "admin-sub".into(),
            iat: Some(iat),
            auth_at: Some(iat),
            aal: Some(aal.into()),
        },
        role: Some(role),
    }
}

fn ok_state() -> State {
    State {
        link_online: true,
        identity_ok: true,
        settings_age_s: Some(30),
        ..State::default()
    }
}

fn open_site() -> Site {
    Site {
        link_power: LinkPower::Battery,
        allow_load_control: true,
        ..Site::default()
    }
}

fn mk(asks: &[Ask]) -> Plan {
    let (s, l) = (settings(), Limits::default());
    plan(asks, &ctx(&s, &l)).unwrap()
}

fn cmd(key: &str, d: Option<i64>) -> Ask {
    Ask::Command {
        key: key.into(),
        duration_s: d,
    }
}

fn refused(p: &Plan, o: &Origin, st: &State, site: &Site) -> &'static str {
    check(p, o, st, site, &settings(), NOW, true)
        .unwrap_err()
        .code
}

#[test]
fn role_and_recent_access_per_class() {
    let admin = user(Role::Admin, NOW - 10, "aal2");
    let (st, site) = (ok_state(), open_site());
    let safe = mk(&[cmd("backlight", None)]);
    let viewer = user(Role::Viewer, NOW, "aal2");
    assert_eq!(refused(&safe, &Origin::Api(&viewer), &st, &site), "role");
    check(
        &safe,
        &Origin::Api(&user(Role::Operator, NOW - 9999, "aal1")),
        &st,
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap();

    let danger = mk(&[Ask::Write {
        key: "charge_voltage".into(),
        value: valid_value("charge_voltage", &settings()),
    }]);
    assert_eq!(
        refused(
            &danger,
            &Origin::Api(&user(Role::Operator, NOW, "aal2")),
            &st,
            &site
        ),
        "role"
    );
    // Admin ma login vecchio.
    assert_eq!(
        refused(
            &danger,
            &Origin::Api(&user(Role::Admin, NOW - 3600, "aal2")),
            &st,
            &site
        ),
        "recent"
    );
    check(
        &danger,
        &Origin::Api(&user(Role::Admin, NOW - 10, "aal1")),
        &st,
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap();

    let critical = mk(&[cmd("load_off", Some(600))]);
    let e = check(
        &critical,
        &Origin::Api(&user(Role::Admin, NOW - 10, "aal1")),
        &st,
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap_err();
    assert!(e.code == "aal2" && e.detail.contains("aal2"), "{e}");
    check(
        &critical,
        &Origin::Api(&user(Role::Admin, NOW - 10, "aal1")),
        &st,
        &site,
        &settings(),
        NOW,
        false,
    )
    .unwrap();
    check(
        &critical,
        &Origin::Api(&admin),
        &st,
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap();
    // Un token macchina non fa azioni danger/critical neanche da operator.
    let tok = Principal {
        identity: Identity::Token {
            id: 1,
            name: "iris".into(),
        },
        role: Some(Role::Operator),
    };
    assert_eq!(refused(&danger, &Origin::Api(&tok), &st, &site), "role");
}

#[test]
fn site_interlock_on_load() {
    let admin = user(Role::Admin, NOW - 10, "aal2");
    let st = ok_state();
    let load_off = mk(&[cmd("load_off", Some(600))]);
    let e = check(
        &load_off,
        &Origin::Api(&admin),
        &st,
        &Site::default(),
        &settings(),
        NOW,
        true,
    )
    .unwrap_err();
    assert_eq!(e.code, "interlock");
    assert!(e.detail.contains("Unknown"), "{e}");
    let load_site = Site {
        link_power: LinkPower::Load,
        allow_load_control: true,
        ..Site::default()
    };
    assert_eq!(
        refused(&load_off, &Origin::Api(&admin), &st, &load_site),
        "interlock"
    );
    let not_allowed = Site {
        allow_load_control: false,
        ..open_site()
    };
    assert_eq!(
        refused(&load_off, &Origin::Api(&admin), &st, &not_allowed),
        "interlock"
    );
    // Modalità uscita e stacco verso l'alto: stesso interblocco; stacco verso il basso no.
    let s = settings();
    let mode = mk(&[Ask::Write {
        key: "output_mode".into(),
        value: if s.output_mode == 1 { 0 } else { 1 },
    }]);
    assert_eq!(
        refused(&mode, &Origin::Api(&admin), &st, &Site::default()),
        "interlock"
    );
    let (lo, hi) = ampinvt::registry::effective_range(
        ampinvt::registry::lookup("cutoff_voltage").unwrap(),
        &s,
        &Limits::default(),
    );
    let cur = i64::from(s.cutoff_cv);
    if hi > cur {
        let up = mk(&[Ask::Write {
            key: "cutoff_voltage".into(),
            value: hi,
        }]);
        assert_eq!(
            refused(&up, &Origin::Api(&admin), &st, &Site::default()),
            "interlock"
        );
    }
    if lo < cur {
        let down = mk(&[Ask::Write {
            key: "cutoff_voltage".into(),
            value: lo,
        }]);
        check(
            &down,
            &Origin::Api(&admin),
            &st,
            &Site::default(),
            &s,
            NOW,
            true,
        )
        .unwrap();
    }
    // Il blocco della carica non tocca il carico.
    check(
        &mk(&[cmd("block_charge", Some(600))]),
        &Origin::Api(&admin),
        &st,
        &Site::default(),
        &s,
        NOW,
        true,
    )
    .unwrap();
}

#[test]
fn timed_durations_bounded() {
    let admin = user(Role::Admin, NOW - 10, "aal2");
    let (st, site) = (ok_state(), open_site());
    assert_eq!(
        refused(
            &mk(&[cmd("block_charge", Some(31 * 60))]),
            &Origin::Api(&admin),
            &st,
            &site
        ),
        "duration"
    );
    assert_eq!(
        refused(
            &mk(&[cmd("block_charge", Some(0))]),
            &Origin::Api(&admin),
            &st,
            &site
        ),
        "duration"
    );
    assert_eq!(
        refused(
            &mk(&[cmd("load_off", Some(7 * 3600))]),
            &Origin::Api(&admin),
            &st,
            &site
        ),
        "duration"
    );
    check(
        &mk(&[cmd("load_off", Some(6 * 3600))]),
        &Origin::Api(&admin),
        &st,
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap();
}

#[test]
fn write_budgets_and_load_switch_gap() {
    let admin = user(Role::Admin, NOW - 10, "aal2");
    let site = open_site();
    let s = settings();
    let w = mk(&[Ask::Write {
        key: "float_voltage".into(),
        value: valid_value("float_voltage", &s),
    }]);
    let mut st = ok_state();
    st.writes_today.insert(0x22, WRITES_PER_PARAM_DAY);
    assert_eq!(refused(&w, &Origin::Api(&admin), &st, &site), "budget");
    let mut st = ok_state();
    st.writes_total_today = WRITES_TOTAL_DAY;
    assert_eq!(refused(&w, &Origin::Api(&admin), &st, &site), "budget");
    let mut st = ok_state();
    st.writes_today.insert(0x22, WRITES_PER_PARAM_DAY - 1);
    check(&w, &Origin::Api(&admin), &st, &site, &s, NOW, true).unwrap();
    // Due scritture dello stesso parametro nello stesso piano contano due.
    let two = mk(&[
        Ask::Write {
            key: "float_voltage".into(),
            value: valid_value("float_voltage", &s),
        },
        Ask::Write {
            key: "float_voltage".into(),
            value: i64::from(s.float_cv),
        },
    ]);
    assert_eq!(refused(&two, &Origin::Api(&admin), &st, &site), "budget");

    let mut st = ok_state();
    st.last_load_switch = Some(NOW - 30);
    assert_eq!(
        refused(
            &mk(&[cmd("load_off", Some(60))]),
            &Origin::Api(&admin),
            &st,
            &site
        ),
        "load_gap"
    );
    assert_eq!(
        refused(
            &mk(&[cmd("load_on", None)]),
            &Origin::Api(&admin),
            &st,
            &site
        ),
        "load_gap"
    );
    st.last_load_switch = Some(NOW - LOAD_SWITCH_GAP_S);
    check(
        &mk(&[cmd("load_on", None)]),
        &Origin::Api(&admin),
        &st,
        &site,
        &s,
        NOW,
        true,
    )
    .unwrap();
}

#[test]
fn link_and_fresh_settings_required() {
    let admin = user(Role::Admin, NOW - 10, "aal2");
    let site = open_site();
    let p = mk(&[cmd("backlight", None)]);
    let st = State {
        link_online: false,
        ..ok_state()
    };
    assert_eq!(refused(&p, &Origin::Api(&admin), &st, &site), "link");
    // Dopo `link.identity` comandi e automazioni restano sospesi finché un admin non conferma (be-83).
    let st = State {
        identity_ok: false,
        ..ok_state()
    };
    assert_eq!(refused(&p, &Origin::Api(&admin), &st, &site), "identity");
    assert_eq!(refused(&p, &Origin::Automation, &st, &site), "identity");
    let st = State {
        settings_age_s: Some(SETTINGS_MAX_AGE_S + 1),
        ..ok_state()
    };
    assert_eq!(
        refused(&p, &Origin::Api(&admin), &st, &site),
        "stale_settings"
    );
    let st = State {
        settings_age_s: None,
        ..ok_state()
    };
    assert_eq!(
        refused(&p, &Origin::Api(&admin), &st, &site),
        "stale_settings"
    );
}

#[test]
fn automations_paused_and_budget() {
    let site = open_site();
    let p = mk(&[cmd("backlight", None)]);
    check(
        &p,
        &Origin::Automation,
        &ok_state(),
        &site,
        &settings(),
        NOW,
        true,
    )
    .unwrap();
    let st = State {
        automation_paused: true,
        ..ok_state()
    };
    assert_eq!(refused(&p, &Origin::Automation, &st, &site), "paused");
    let st = State {
        automation_today: RULE_ACTIONS_DAY,
        ..ok_state()
    };
    assert_eq!(refused(&p, &Origin::Automation, &st, &site), "budget");
}
