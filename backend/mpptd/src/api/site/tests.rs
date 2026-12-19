//! Piani `site` dall'API col simulatore (`Rig` delle azioni): nessun frame sul bus, conferme della classe `critical`.

use std::time::Duration;

use axum::extract::State;
use serde_json::{json, Value};

use super::*;
use crate::api::actions::tests::{admin, operator, out, Rig};
use crate::auth::Identity;
use crate::control::guard::LinkPower;

fn site(set: Value) -> Value {
    json!({"site": {"set": set}})
}

async fn read(rig: &Rig, p: &Principal) -> (u16, Value) {
    out(get(p.clone(), State(rig.st.clone())).await).await
}

fn admin_aal1() -> Principal {
    Principal {
        identity: Identity::User {
            sub: "admin-sub".into(),
            iat: Some(unix_now()),
            auth_at: Some(unix_now()),
            aal: Some("aal1".into()),
        },
        role: Some(Role::Admin),
    }
}

#[tokio::test]
async fn get_site_per_chi_legge() {
    let rig = Rig::new().await;
    let (c, j) = read(&rig, &operator()).await;
    assert_eq!(c, 200, "{j}");
    assert_eq!(j["link_power"], "unknown");
    assert_eq!(j["allow_load_control"], false);
    assert_eq!(j["max_load_off_s"], 21600);
    assert_eq!(j["sources"]["allow_load_control"], "module");
    assert_eq!(j["module"]["poll_live_s"], 3);
}

#[tokio::test]
async fn piano_site_critical_senza_bus_registrato_e_in_vigore() {
    let rig = Rig::new().await;
    let tx = rig.tx(|_| true);
    let (c, p) = rig
        .plan(&operator(), site(json!({"poll_idle_s": 60})))
        .await;
    assert_eq!(c, 403, "solo admin: {p}");
    let (c, p) = rig
        .plan(
            &admin(),
            site(json!({"poll_idle_s": 60, "max_block_charge_s": 600})),
        )
        .await;
    assert_eq!((c, p["class"].as_str()), (200, Some("critical")), "{p}");
    assert_eq!(p["requires"]["aal2"], true);
    assert_eq!(p["steps"], json!([]));
    assert_eq!(p["site"].as_array().unwrap().len(), 2);
    let (id, phrase) = (p["id"].as_str().unwrap(), p["phrase"].as_str().unwrap());

    let (c, r) = rig
        .apply(&admin(), id, json!({"confirm": true}), unix_now())
        .await;
    assert_eq!((c, r["code"].as_str()), (428, Some("phrase")), "{r}");
    let (c, r) = rig
        .apply(&admin(), id, json!({"phrase": phrase}), unix_now())
        .await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
    let (c, _) = rig
        .apply(&admin(), id, json!({"phrase": phrase}), unix_now())
        .await;
    assert_eq!(c, 410, "una volta sola");

    assert_eq!(rig.tx(|_| true), tx, "nessun frame sul bus");
    let rows = rig.rows();
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|r| r.kind == "site" && r.state == "applied" && r.class == "critical"));
    assert!(rows
        .iter()
        .any(|r| r.key == "poll_idle_s" && r.before == Some(30) && r.after == Some(60)));
    assert_eq!(rig.st.control.site().max_block_charge_s, 600);
    let poller = rig.st.poller().unwrap();
    assert_eq!(
        poller.interval(),
        Duration::from_secs(60),
        "poller aggiornato subito"
    );
    let (_, j) = read(&rig, &operator()).await;
    assert_eq!(
        (
            j["poll_idle_s"].as_u64(),
            j["sources"]["poll_idle_s"].as_str()
        ),
        (Some(60), Some("app"))
    );
    let kv = rig
        .st
        .store
        .lock()
        .unwrap()
        .kv_get(crate::control::site::KV_KEY)
        .unwrap();
    assert!(kv.unwrap().contains("\"poll_idle_s\":60"));

    // Le guardie usano subito il nuovo tetto: blocco carica di 20 min oltre i 10 nuovi.
    let (c, p) = rig
        .plan(
            &admin(),
            json!({"steps": [{"type": "command", "key": "block_charge", "duration_s": 1200}]}),
        )
        .await;
    assert_eq!(c, 200, "{p}");
    let (c, r) = rig
        .apply(
            &admin(),
            p["id"].as_str().unwrap(),
            json!({"phrase": p["phrase"]}),
            unix_now(),
        )
        .await;
    assert_eq!((c, r["code"].as_str()), (400, Some("duration")), "{r}");
}

#[tokio::test]
async fn aal2_obbligatorio_per_applicare() {
    let rig = Rig::new().await;
    let (c, p) = rig
        .plan(&admin_aal1(), site(json!({"poll_live_s": 5})))
        .await;
    assert_eq!(c, 200, "{p}");
    let (c, r) = rig
        .apply(
            &admin_aal1(),
            p["id"].as_str().unwrap(),
            json!({"phrase": p["phrase"]}),
            unix_now(),
        )
        .await;
    assert_eq!((c, r["code"].as_str()), (403, Some("aal2")), "{r}");
    assert_eq!(rig.st.control.settings().current().poll_live_s, 3);
}

#[tokio::test]
async fn carico_con_link_power_load_rifiutato_anche_a_piano() {
    let rig = Rig::new().await;
    let (c, r) = rig
        .plan(&admin(), site(json!({"allow_load_control": true})))
        .await;
    assert_eq!((c, r["code"].as_str()), (422, Some("interlock")), "{r}");
    let (c, r) = rig
        .plan(
            &admin(),
            site(json!({"allow_load_control": true, "link_power": "load"})),
        )
        .await;
    assert_eq!((c, r["code"].as_str()), (422, Some("interlock")), "{r}");
    assert!(r["detail"]
        .as_str()
        .unwrap()
        .contains("nessuno la riaccende"));
    assert!(!rig.st.control.site().allow_load_control);
    assert_eq!(rig.st.control.site().link_power, LinkPower::Unknown);
    let (c, r) = rig
        .plan(
            &admin(),
            json!({"steps": [{"type": "command", "key": "backlight"}], "site": {"set": {}}}),
        )
        .await;
    assert_eq!(c, 400, "{r}");
}
