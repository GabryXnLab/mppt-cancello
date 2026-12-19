//! API delle macro: gestori chiamati direttamente su un archivio in memoria, senza collegamento
//! (piano e avvio col simulatore: scenario `prova.sh macro`).

use std::sync::{Arc, Mutex};

use axum::body::{to_bytes, Bytes};
use serde_json::json;

use super::*;
use crate::auth::{Auth, Identity};
use crate::events::Hub;
use crate::link::state::Link;

fn state() -> AppState {
    let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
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

fn m(id: &str) -> Value {
    json!({"id": id, "name": "Luce", "steps": [{"type": "command", "key": "backlight"}]})
}

async fn post_as(st: &AppState, role: Role, v: Value) -> (u16, Value) {
    out(create(who(role), State(st.clone()), Bytes::from(v.to_string())).await).await
}

#[tokio::test]
async fn roles_create_off_and_edit_by_operator_keeps_it_off() {
    let st = state();
    assert_eq!(post_as(&st, Role::Viewer, m("a")).await.0, 403);
    let (s, j) = post_as(&st, Role::Operator, m("a")).await;
    assert_eq!((s, j["enabled"].clone()), (201, json!(false)));
    assert_eq!(post_as(&st, Role::Operator, m("a")).await.0, 409);
    let mut on = m("b");
    on["enabled"] = json!(true);
    assert_eq!(post_as(&st, Role::Operator, on.clone()).await.0, 403);
    assert_eq!(post_as(&st, Role::Admin, on).await.1["enabled"], true);
    // L'operator non accende né spegne; cambiando una macro accesa la lascia spenta.
    let e = enable(who(Role::Operator), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(e).await.0, 403);
    let e = enable(who(Role::Admin), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(e).await.1["enabled"], true);
    let mut changed = m("a");
    changed["name"] = json!("Altra");
    let p = put(
        who(Role::Operator),
        State(st.clone()),
        Path("a".into()),
        Bytes::from(changed.to_string()),
    )
    .await;
    let (s, j) = out(p).await;
    assert_eq!(
        (s, j["enabled"].clone(), j["macro"]["name"].clone()),
        (200, json!(false), json!("Altra"))
    );
    let p = put(
        who(Role::Operator),
        State(st.clone()),
        Path("a".into()),
        Bytes::from(m("zzz").to_string()),
    )
    .await;
    assert_eq!(out(p).await.0, 400, "id del corpo diverso dalla rotta");
}

#[tokio::test]
async fn invalid_macros_are_400_and_unknown_is_404() {
    let st = state();
    let bad = json!({"id": "x", "steps": [{"type": "write", "key": "model_code", "value": 1}]});
    let (s, _) = post_as(&st, Role::Operator, bad).await;
    assert_eq!(s, 400);
    let g = get(who(Role::Viewer), State(st.clone()), Path("nulla".into())).await;
    assert_eq!(out(g).await.0, 404);
    let d = delete(who(Role::Operator), State(st.clone()), Path("nulla".into())).await;
    assert_eq!(out(d).await.0, 404);
}

#[tokio::test]
async fn plan_and_dry_run_need_the_settings_and_the_right_role() {
    let st = state();
    post_as(&st, Role::Operator, m("a")).await;
    let pl = plan(who(Role::Viewer), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(pl).await.0, 403);
    // Nessun B2 letto: né piano né dry-run.
    let pl = plan(who(Role::Operator), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(pl).await.0, 503);
    let dr = dry_run(who(Role::Viewer), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(dr).await.0, 503);
}

#[tokio::test]
async fn runs_are_listed_from_rule_runs() {
    let st = state();
    post_as(&st, Role::Operator, m("a")).await;
    st.store
        .lock()
        .unwrap()
        .insert_rule_run(&RunRow {
            id: 0,
            ts: 5,
            rule_id: run_key("a"),
            decision: "expect_failed".into(),
            detail: "x".into(),
            action_ids: vec![1, 2],
        })
        .unwrap();
    let r = runs(
        who(Role::Viewer),
        State(st.clone()),
        Path("a".into()),
        RawQuery(None),
    )
    .await;
    let (s, j) = out(r).await;
    assert_eq!(s, 200);
    assert_eq!(j["items"][0]["state"], "expect_failed");
    assert_eq!(j["items"][0]["macro_id"], "a");
    assert_eq!(j["items"][0]["action_ids"], json!([1, 2]));
}
