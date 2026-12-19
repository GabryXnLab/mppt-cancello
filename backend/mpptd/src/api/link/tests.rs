use axum::extract::State;
use serde_json::json;

use super::*;
use crate::api::actions::tests::{admin, backlight, operator, out, Rig};
use crate::auth::Identity;

#[tokio::test]
async fn conferma_dell_identita_solo_admin_recente_e_registrata() {
    let rig = Rig::new().await;
    rig.st.link.suspend_identity_for_test();

    // Sospeso: anche un comando `safe` è rifiutato col codice `identity`, e niente va sul bus.
    let apply = |id: String| {
        let rig = &rig;
        async move { rig.apply(&operator(), &id, json!({}), unix_now()).await }
    };
    let (_, p) = rig.plan(&operator(), backlight()).await;
    let (_, r) = apply(p["id"].as_str().unwrap().into()).await;
    assert_eq!(r["code"].as_str(), Some("identity"), "{r}");
    assert_eq!(rig.tx(|b| b[1] == 0xC0), 0);

    let (s, b) = out(confirm_identity(operator(), State(rig.st.clone())).await).await;
    assert_eq!((s, b["code"].as_str()), (403, Some("role")), "{b}");
    let old = Principal {
        identity: Identity::User {
            sub: "admin-sub".into(),
            iat: Some(unix_now() - 3600),
            auth_at: Some(unix_now() - 3600),
            aal: Some("aal2".into()),
        },
        role: Some(Role::Admin),
    };
    let (s, b) = out(confirm_identity(old, State(rig.st.clone())).await).await;
    assert_eq!((s, b["code"].as_str()), (403, Some("recent")), "{b}");
    assert!(!rig.st.link.identity_ok());

    let (s, b) = out(confirm_identity(admin(), State(rig.st.clone())).await).await;
    assert_eq!(s, 200, "{b}");
    assert!(rig.st.link.identity_ok() && b["action_id"].as_i64().unwrap() > 0);
    let rows = rig.rows();
    assert!(rows
        .iter()
        .any(|r| r.kind == "identity" && r.actor == "admin-sub" && r.state == "applied"));

    let (_, p) = rig.plan(&operator(), backlight()).await;
    let (_, r) = apply(p["id"].as_str().unwrap().into()).await;
    assert_eq!(r["state"].as_str(), Some("applied"), "{r}");
    let rows = rig.rows();

    // Già confermato: nessuna riga in più.
    let (s, b) = out(confirm_identity(admin(), State(rig.st.clone())).await).await;
    assert_eq!((s, b["action_id"].is_null()), (200, true));
    assert_eq!(rig.rows().len(), rows.len());
}
