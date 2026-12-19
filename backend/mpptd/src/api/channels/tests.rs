use axum::body::Bytes;
use axum::extract::State;
use serde_json::{json, Value};

use super::*;
use crate::api::actions::tests::{admin, operator, out, Rig};

async fn put_as(rig: &Rig, p: &Principal, body: Value) -> (u16, Value) {
    out(put(
        p.clone(),
        State(rig.st.clone()),
        Bytes::from(body.to_string()),
    )
    .await)
    .await
}

#[tokio::test]
async fn canali_solo_admin_senza_segreti_e_con_modifiche_parziali() {
    let rig = Rig::new().await;
    let (s, b) = out(get(operator(), State(rig.st.clone())).await).await;
    assert_eq!(s, 403, "{b}");
    let (s, b) = put_as(&rig, &operator(), json!({"channels": []})).await;
    assert_eq!(s, 403, "{b}");

    let (s, b) = out(get(admin(), State(rig.st.clone())).await).await;
    assert_eq!(s, 200, "{b}");
    let ch = b["channels"].as_array().unwrap();
    assert_eq!(ch.len(), 2);
    assert!(ch
        .iter()
        .all(|c| c["configured"] == false && c["enabled"] == true));

    let (s, b) = put_as(
        &rig,
        &admin(),
        json!({"channels": [{"channel": "ntfy", "enabled": false, "min_priority": "high"}]}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (_, b) = put_as(
        &rig,
        &admin(),
        json!({"channels": [{"channel": "ntfy", "min_gap_s": 60}]}),
    )
    .await;
    let ntfy = &b["channels"][0];
    assert_eq!(
        (
            ntfy["channel"].as_str(),
            ntfy["enabled"].as_bool(),
            ntfy["min_priority"].as_str(),
            ntfy["min_gap_s"].as_i64()
        ),
        (Some("ntfy"), Some(false), Some("high"), Some(60)),
        "{b}"
    );
    assert_eq!(b["channels"][1]["enabled"], true, "telegram invariato");
    // Persistito: lo vede anche il Notifier.
    assert!(!rig.st.notifier.prefs().unwrap().get("ntfy").enabled);
    // Nessun campo che somigli a un segreto.
    assert!(!b.to_string().contains("token"));

    for bad in [
        json!({"channels": [{"channel": "sms"}]}),
        json!({"channels": [{"channel": "ntfy", "min_gap_s": -1}]}),
        json!({"channels": [{"channel": "ntfy", "min_priority": "boh"}]}),
        json!({"nope": 1}),
    ] {
        let (s, b) = put_as(&rig, &admin(), bad).await;
        assert_eq!(s, 400, "{b}");
    }
}
