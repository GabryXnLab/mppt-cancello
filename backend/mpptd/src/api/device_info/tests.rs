use axum::extract::State;

use super::*;
use crate::api::actions::tests::{operator, out, Rig};
use crate::link::state::Link;

#[tokio::test]
async fn info_letta_una_volta_poi_dalla_cache_e_rilettura_forzata() {
    let rig = Rig::new().await;
    let b1 = || rig.tx(|b| b[1] == 0xB1);
    assert_eq!(b1(), 0);
    let (s, a) = out(get(operator(), State(rig.st.clone())).await).await;
    assert_eq!(s, 200, "{a}");
    assert_eq!(b1(), 1);
    assert_eq!(a["address"], 1);
    assert!(a["model_code"].is_number() && a["settings"]["charge_cv"].is_number());
    let un = a["unmapped"].as_array().unwrap();
    assert_eq!(un.len(), 16, "{a}");
    assert_eq!(a["frame"].as_str().unwrap().len(), 93 * 2);

    // Seconda lettura: dalla cache, niente sul bus; l'età cresce.
    let (_, c) = out(get(operator(), State(rig.st.clone())).await).await;
    assert_eq!(b1(), 1);
    assert_eq!(c["read_at"], a["read_at"]);

    let (s, _) = out(refresh(operator(), State(rig.st.clone())).await).await;
    assert_eq!((s, b1()), (200, 2));
}

#[tokio::test]
async fn senza_collegamento_e_503_problem() {
    let rig = Rig::new().await;
    let mut st = rig.st.clone();
    st.link = std::sync::Arc::new(Link::new());
    let (s, b) = out(get(operator(), State(st)).await).await;
    assert_eq!((s, b["code"].as_str()), (503, Some("link")), "{b}");
}
