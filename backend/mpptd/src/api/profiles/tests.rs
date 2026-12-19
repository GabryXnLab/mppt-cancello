//! API dei profili: gestori chiamati direttamente su un archivio in memoria, senza collegamento
//! (piano e applicazione col simulatore: scenario `prova.sh profili`).

use std::sync::{Arc, Mutex};

use axum::body::{to_bytes, Bytes};
use serde_json::json;

use super::*;
use crate::auth::{Auth, Identity};
use crate::events::Hub;
use crate::link::state::Link;

fn state() -> AppState {
    let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    profile::seed(&store.lock().unwrap()).unwrap();
    AppState {
        link: Arc::new(Link::new()),
        poller: Arc::default(),
        store: store.clone(),
        tz: "Europe/Rome".into(),
        started: unix_now(),
        auth: Arc::new(Auth::new(None, None, true)),
        notifier: Arc::new(crate::notify::Notifier::new(store, Default::default()).unwrap()),
        events: Hub::new(),
        control: Arc::default(),
    }
}

fn who(role: Role) -> Principal {
    Principal {
        identity: Identity::Token {
            id: 1,
            name: "t".into(),
        },
        role: Some(role),
    }
}

async fn out(r: Response) -> (u16, Value) {
    let s = r.status().as_u16();
    let b = to_bytes(r.into_body(), 1 << 20).await.unwrap();
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn put_as(st: &AppState, role: Role, id: &str, v: Value) -> (u16, Value) {
    out(put(
        who(role),
        State(st.clone()),
        Path(id.into()),
        Bytes::from(v.to_string()),
    )
    .await)
    .await
}

#[tokio::test]
async fn baseline_c_e_sempre_e_non_si_tocca() {
    let st = state();
    let (s, j) = out(get(
        who(Role::Viewer),
        State(st.clone()),
        Path("baseline".into()),
    )
    .await)
    .await;
    assert_eq!(s, 200);
    assert_eq!(j["builtin"], true);
    assert_eq!(j["values"]["charge_voltage"], 1450);
    assert_eq!(j["diff"], Value::Null); // nessuna lettura di B2 ancora
    let v = json!({"name": "x", "values": {"delay_on": 5}});
    assert_eq!(put_as(&st, Role::Admin, "baseline", v).await.0, 409);
    let d = delete(who(Role::Admin), State(st.clone()), Path("baseline".into())).await;
    assert_eq!(out(d).await.0, 409);
}

#[tokio::test]
async fn ruoli_e_validazione() {
    let st = state();
    let ok = json!({"name": "Inverno", "values": {"float_voltage": 1370}});
    assert_eq!(
        put_as(&st, Role::Viewer, "inverno", ok.clone()).await.0,
        403
    );
    assert_eq!(
        put_as(&st, Role::Operator, "inverno", ok.clone()).await.0,
        201
    );
    assert_eq!(put_as(&st, Role::Operator, "inverno", ok).await.0, 200);
    for (id, v) in [
        ("Maiuscole", json!({"name": "x", "values": {"delay_on": 5}})),
        ("a", json!({"name": "x"})),
        ("a", json!({"name": " ", "values": {"delay_on": 5}})),
    ] {
        assert_eq!(put_as(&st, Role::Operator, id, v).await.0, 400, "{id}");
    }
    // il codice modello e la tensione nominale non entrano in nessun profilo; né un valore fuori protocollo
    for k in ["model_code", "nominal_voltage", "inesistente"] {
        let v = json!({"name": "x", "values": {k: 1}});
        assert_eq!(put_as(&st, Role::Operator, "a", v).await.0, 422, "{k}");
    }
    let v = json!({"name": "x", "values": {"float_voltage": 70000}});
    assert_eq!(put_as(&st, Role::Operator, "a", v).await.0, 422);
    let v = json!({"name": "x", "values": {}});
    assert_eq!(put_as(&st, Role::Operator, "a", v).await.0, 422);
    // lettura: viewer sì, elenco con baseline e inverno
    let (s, j) = out(list(who(Role::Viewer), State(st.clone())).await).await;
    assert_eq!((s, j["items"].as_array().unwrap().len()), (200, 2));
    // cancellazione: operator sì, poi 404; viewer no
    let del = |r: Role| delete(who(r), State(st.clone()), Path("inverno".into()));
    assert_eq!(out(del(Role::Viewer).await).await.0, 403);
    assert_eq!(out(del(Role::Operator).await).await.0, 204);
    assert_eq!(out(del(Role::Operator).await).await.0, 404);
}

#[tokio::test]
async fn piano_senza_impostazioni_e_profilo_ignoto() {
    let st = state();
    let pl = |r: Role, id: &str| plan(who(r), State(st.clone()), Path(id.into()));
    assert_eq!(out(pl(Role::Viewer, "baseline").await).await.0, 403);
    assert_eq!(out(pl(Role::Operator, "nulla").await).await.0, 404);
    assert_eq!(out(pl(Role::Operator, "baseline").await).await.0, 503);
}
