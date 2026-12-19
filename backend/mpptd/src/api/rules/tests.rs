//! API delle regole: gestori chiamati direttamente su un archivio in memoria, senza collegamento.

use std::sync::{Arc, Mutex};

use axum::body::{to_bytes, Bytes};
use axum::extract::{Path, RawQuery, State};
use serde_json::{json, Value};

use super::*;
use crate::auth::{Auth, Identity};
use crate::events::Hub;
use crate::link::state::Link;
use crate::store::Store;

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

fn body(v: Value) -> Bytes {
    Bytes::from(v.to_string())
}

fn notify_rule(id: &str) -> Value {
    json!({"id": id, "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0},
        "actions": [{"type": "notify", "title": "bassa"}]})
}

#[tokio::test]
async fn permessi_per_ruolo() {
    let st = state();
    let post = |p: Principal, v: Value| create(p, State(st.clone()), body(v));
    // viewer: solo lettura
    assert_eq!(
        out(post(who(Role::Viewer), notify_rule("a")).await).await.0,
        403
    );
    // operator: crea di sola notifica, spenta
    let (s, j) = out(post(who(Role::Operator), notify_rule("a")).await).await;
    assert_eq!((s, j["enabled"].clone()), (201, json!(false)));
    assert_eq!(
        out(post(who(Role::Operator), notify_rule("a")).await)
            .await
            .0,
        409
    );
    // ... ma non accende, non dà permessi, non aggiunge comandi
    let mut on = notify_rule("b");
    on["enabled"] = json!(true);
    assert_eq!(
        out(post(who(Role::Operator), on.clone()).await).await.0,
        403
    );
    let mut perm = notify_rule("b");
    perm["permissions"] = json!({"may_command": true});
    assert_eq!(
        out(post(who(Role::Operator), perm.clone()).await).await.0,
        403
    );
    let mut cmd = notify_rule("b");
    cmd["actions"] = json!([{"type": "command", "key": "backlight"}]);
    assert_eq!(
        out(post(who(Role::Operator), cmd.clone()).await).await.0,
        403
    );
    // admin: tutto
    assert_eq!(out(post(who(Role::Admin), on).await).await.0, 201);
    assert_eq!(out(post(who(Role::Admin), cmd).await).await.0, 409);
    cmd = notify_rule("c");
    cmd["actions"] = json!([{"type": "command", "key": "backlight"}]);
    cmd["permissions"] = json!({"may_command": true});
    assert_eq!(out(post(who(Role::Admin), cmd).await).await.0, 201);
    // l'operator non modifica né cancella la regola con comandi, e non la accende
    let put_c = |p: Principal| {
        put(
            p,
            State(st.clone()),
            Path("c".into()),
            body(notify_rule("c")),
        )
    };
    assert_eq!(out(put_c(who(Role::Operator)).await).await.0, 403);
    assert_eq!(
        out(delete(who(Role::Operator), State(st.clone()), Path("c".into())).await)
            .await
            .0,
        403
    );
    assert_eq!(
        out(enable(who(Role::Operator), State(st.clone()), Path("a".into())).await)
            .await
            .0,
        403
    );
    let (s, j) = out(enable(who(Role::Admin), State(st.clone()), Path("a".into())).await).await;
    assert_eq!((s, j["enabled"].clone()), (200, json!(true)));
    // PUT dell'operator conserva `enabled`; id incoerente e JSON sbagliato: 400
    let (s, j) = out(put(
        who(Role::Operator),
        State(st.clone()),
        Path("a".into()),
        body(notify_rule("a")),
    )
    .await)
    .await;
    assert_eq!((s, j["enabled"].clone()), (200, json!(true)));
    let wrong = put(
        who(Role::Operator),
        State(st.clone()),
        Path("a".into()),
        body(notify_rule("z")),
    );
    assert_eq!(out(wrong.await).await.0, 400);
    assert_eq!(
        out(post(who(Role::Admin), json!({"id": "x"})).await)
            .await
            .0,
        400
    );
    // elenco, lettura, cancellazione
    let (_, l) = out(list(who(Role::Viewer), State(st.clone())).await).await;
    assert_eq!(l["items"].as_array().unwrap().len(), 3);
    let d = delete(who(Role::Operator), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(d).await.0, 204);
    let g = get(who(Role::Viewer), State(st.clone()), Path("a".into())).await;
    assert_eq!(out(g).await.0, 404);
}

#[tokio::test]
async fn dry_run_replay_runs_e_pausa() {
    let st = state();
    out(create(who(Role::Admin), State(st.clone()), body(notify_rule("a"))).await).await;
    let (s, j) = out(dry_run(who(Role::Viewer), State(st.clone()), Path("a".into())).await).await;
    assert_eq!((s, j["decision"].clone()), (200, json!("nothing")));
    let bad = replay(
        who(Role::Viewer),
        State(st.clone()),
        Path("a".into()),
        RawQuery(Some("from=10&to=5".into())),
    );
    assert_eq!(out(bad.await).await.0, 400);
    let ok = replay(
        who(Role::Viewer),
        State(st.clone()),
        Path("a".into()),
        RawQuery(Some("from=0&to=100".into())),
    );
    let (s, j) = out(ok.await).await;
    assert_eq!((s, j["samples"].clone()), (200, json!(0)));
    let (s, j) = out(runs(
        who(Role::Viewer),
        State(st.clone()),
        Path("a".into()),
        RawQuery(None),
    )
    .await)
    .await;
    assert_eq!((s, j["items"].clone()), (200, json!([])));
    // pausa e ripresa
    let (s, j) = out(pause(
        who(Role::Operator),
        State(st.clone()),
        body(json!({"duration_s": 600})),
    )
    .await)
    .await;
    assert_eq!((s, j["paused"].clone()), (200, json!(true)));
    let (_, j) = out(automation(who(Role::Viewer), State(st.clone())).await).await;
    assert_eq!(j["paused"], json!(true));
    assert_eq!(
        out(pause(who(Role::Viewer), State(st.clone()), Bytes::new()).await)
            .await
            .0,
        403
    );
    assert_eq!(
        out(pause(
            who(Role::Operator),
            State(st.clone()),
            body(json!({"duration_s": 0}))
        )
        .await)
        .await
        .0,
        400
    );
    // senza scadenza: solo admin con accesso recente (un token non basta)
    let null = || body(json!({"duration_s": null}));
    assert_eq!(
        out(pause(who(Role::Operator), State(st.clone()), null()).await)
            .await
            .0,
        403
    );
    assert_eq!(
        out(pause(who(Role::Admin), State(st.clone()), null()).await)
            .await
            .0,
        403
    );
    let admin = Principal {
        identity: Identity::User {
            sub: "u".into(),
            iat: Some(unix_now()),
            auth_at: Some(unix_now()),
            aal: None,
        },
        role: Some(Role::Admin),
    };
    let (s, j) = out(pause(admin, State(st.clone()), null()).await).await;
    assert_eq!((s, j), (200, json!({"paused": true, "paused_until": null})));
    let (_, j) = out(automation(who(Role::Viewer), State(st.clone())).await).await;
    assert_eq!(j, json!({"paused": true, "paused_until": null}));
    let (kind, n) = {
        let s = st.store.lock().unwrap();
        (
            s.actions_since(0).unwrap().last().map(|a| a.kind.clone()),
            s.kv_get(crate::auto::pause::REMINDED).unwrap(),
        )
    };
    assert_eq!(
        (kind.as_deref(), n.as_deref()),
        (Some("automation_pause"), Some("0"))
    );
    let (_, j) = out(resume(who(Role::Operator), State(st.clone())).await).await;
    assert_eq!(j["paused"], json!(false));
}
