use serde_json::json;

use super::*;

fn module(link_power: LinkPower) -> SiteSettings {
    SiteSettings::new(
        Site {
            link_power,
            ..Site::default()
        },
        Limits::default(),
        PollConfig::default(),
    )
}

fn change(set: Value, reset: &[&str]) -> SiteChange {
    SiteChange {
        set: set.as_object().unwrap().clone(),
        reset: reset.iter().map(ToString::to_string).collect(),
    }
}

fn code(s: &SiteSettings, set: Value, reset: &[&str]) -> &'static str {
    s.propose(&change(set, reset)).unwrap_err().code
}

#[test]
fn senza_modifiche_valgono_i_parametri_del_modulo() {
    let s = module(LinkPower::Load);
    let j = s.json();
    assert_eq!(j["link_power"], "load");
    assert_eq!(j["allow_load_control"], false);
    assert_eq!(
        (j["poll_idle_s"].as_u64(), j["poll_live_s"].as_u64()),
        (Some(30), Some(3))
    );
    assert_eq!(j["sim_monthly_cap_mb"], 0);
    assert_eq!(j["charge_range"], json!({"min": 1400, "max": 1470}));
    assert_eq!(
        (
            j["max_block_charge_s"].as_i64(),
            j["max_load_off_s"].as_i64()
        ),
        (Some(1800), Some(21600))
    );
    assert!(j["sources"]
        .as_object()
        .unwrap()
        .values()
        .all(|v| v == "module"));
    assert_eq!(j["sources"].as_object().unwrap().len(), 10);
    assert_eq!(
        s.site(),
        Site {
            link_power: LinkPower::Load,
            ..Site::default()
        }
    );
}

#[test]
fn controllo_del_carico_rifiutato_con_link_power_load_o_unknown() {
    for lp in [LinkPower::Load, LinkPower::Unknown] {
        let s = module(lp);
        let r = s
            .propose(&change(json!({"allow_load_control": true}), &[]))
            .unwrap_err();
        assert_eq!(r.code, "interlock");
        assert!(r.detail.contains("sotto l'uscita LOAD"), "{}", r.detail);
    }
    let s = module(LinkPower::Load);
    assert_eq!(
        code(
            &s,
            json!({"allow_load_control": true, "link_power": "load"}),
            &[]
        ),
        "interlock"
    );
    assert_eq!(
        code(
            &s,
            json!({"allow_load_control": true, "link_power": "unknown"}),
            &[]
        ),
        "interlock"
    );
}

#[test]
fn una_volta_aperto_non_si_torna_a_load_senza_chiudere() {
    let store = Store::open_in_memory().unwrap();
    let mut s = module(LinkPower::Load);
    let p = s
        .propose(&change(
            json!({"link_power": "battery", "allow_load_control": true}),
            &[],
        ))
        .unwrap();
    assert!(p
        .warnings
        .iter()
        .any(|w| w.contains("comandabile da remoto")));
    s.commit(&store, &p).unwrap();
    assert!(s.site().allow_load_control && s.site().link_power == LinkPower::Battery);
    // `link_power` di nuovo a load (o al modulo, che è load) con il carico ancora abilitato: rifiutato.
    assert_eq!(code(&s, json!({"link_power": "load"}), &[]), "interlock");
    assert_eq!(code(&s, json!({}), &["link_power"]), "interlock");
    // Chiudendo il carico nello stesso piano va.
    let p = s
        .propose(&change(
            json!({"allow_load_control": false}),
            &["link_power"],
        ))
        .unwrap();
    s.commit(&store, &p).unwrap();
    assert_eq!(s.site().link_power, LinkPower::Load);
    assert!(!s.site().allow_load_control);
}

#[test]
fn valori_fuori_dai_limiti_o_sconosciuti_rifiutati() {
    let s = module(LinkPower::Load);
    assert_eq!(code(&s, json!({"poll_idle_s": 1}), &[]), "limits");
    assert_eq!(code(&s, json!({"poll_live_s": 0}), &[]), "limits");
    assert_eq!(
        code(&s, json!({"poll_live_s": 40}), &[]),
        "limits",
        "live > idle"
    );
    assert_eq!(
        code(&s, json!({"charge_range": {"min": 1470, "max": 1400}}), &[]),
        "limits"
    );
    assert_eq!(
        code(&s, json!({"cutoff_range": {"min": 500, "max": 1100}}), &[]),
        "limits"
    );
    assert_eq!(code(&s, json!({"max_load_off_s": 10}), &[]), "limits");
    assert_eq!(
        code(&s, json!({"max_block_charge_s": 200_000}), &[]),
        "limits"
    );
    assert_eq!(code(&s, json!({"link_power": "solar"}), &[]), "bad_request");
    assert_eq!(code(&s, json!({"poll_idle_s": "60"}), &[]), "bad_request");
    assert_eq!(code(&s, json!({"tz": "UTC"}), &[]), "unknown");
    assert_eq!(code(&s, json!({}), &["boh"]), "unknown");
    assert_eq!(
        code(&s, json!({"poll_idle_s": 60}), &["poll_idle_s"]),
        "bad_request"
    );
    assert_eq!(code(&s, json!({}), &[]), "empty");
    assert_eq!(
        code(&s, json!({}), &["poll_idle_s"]),
        "empty",
        "già del modulo"
    );
}

#[test]
fn le_modifiche_sopravvivono_al_riavvio_e_si_annullano_con_reset() {
    let store = Store::open_in_memory().unwrap();
    let mut s = module(LinkPower::Load);
    let p = s
        .propose(&change(
            json!({"poll_idle_s": 120, "sim_monthly_cap_mb": 500, "float_range": {"min": 1360, "max": 1380}}),
            &[],
        ))
        .unwrap();
    assert_eq!(p.diffs.len(), 3);
    assert!(p.diffs.iter().all(|d| d.source == "app"));
    s.commit(&store, &p).unwrap();
    assert_eq!(s.poll().idle, Duration::from_secs(120));
    assert_eq!(s.poll().monthly_cap_bytes, Some(500 * MB));
    assert_eq!(
        s.limits().float_cv,
        Range {
            min: 1360,
            max: 1380
        }
    );

    // «Riavvio»: stessi parametri del modulo, modifiche dal kv.
    let r = module(LinkPower::Load).load(&store).unwrap();
    assert_eq!(r.current(), s.current());
    let j = r.json();
    assert_eq!(j["sources"]["poll_idle_s"], "app");
    assert_eq!(j["sources"]["link_power"], "module");
    assert_eq!(j["module"]["poll_idle_s"], 30);

    // Un piano fatto prima di un altro cambio non si applica.
    let stale = r.propose(&change(json!({}), &["poll_idle_s"])).unwrap();
    let mut r = r;
    let other = r.propose(&change(json!({"poll_live_s": 5}), &[])).unwrap();
    r.commit(&store, &other).unwrap();
    assert_eq!(
        r.commit(&store, &stale).unwrap_err().code,
        "settings_changed"
    );

    let p = r.propose(&change(json!({}), &["poll_idle_s"])).unwrap();
    assert_eq!(p.diffs[0].source, "module");
    r.commit(&store, &p).unwrap();
    assert_eq!(r.poll().idle, Duration::from_secs(30));
}

#[test]
fn kv_illeggibile_lascia_i_parametri_del_modulo() {
    let store = Store::open_in_memory().unwrap();
    store.kv_set(KV_KEY, "{\"link_power\": \"solar\"}").unwrap();
    let s = module(LinkPower::Load).load(&store).unwrap();
    assert_eq!(s.site().link_power, LinkPower::Load);
    assert!(s.json()["sources"]
        .as_object()
        .unwrap()
        .values()
        .all(|v| v == "module"));
}
