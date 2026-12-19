//! API degli script: gestori chiamati direttamente su un archivio in memoria, senza collegamento.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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

fn script(id: &str, source: &str) -> Value {
    json!({"id": id, "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0},
        "source": source})
}

#[tokio::test]
async fn permessi_per_ruolo() {
    let st = state();
    let post = |p: Principal, v: Value| create(p, State(st.clone()), body(v));
    let s = script("a", "notify(\"x\");");
    assert_eq!(out(post(who(Role::Viewer), s.clone()).await).await.0, 403);
    // operator: crea senza permessi, spento
    let (c, j) = out(post(who(Role::Operator), s.clone()).await).await;
    assert_eq!((c, j["enabled"].clone()), (201, json!(false)));
    assert_eq!(out(post(who(Role::Operator), s.clone()).await).await.0, 409);
    // ... non accende né dà permessi
    let mut on = script("b", "notify(\"x\");");
    on["enabled"] = json!(true);
    assert_eq!(
        out(post(who(Role::Operator), on.clone()).await).await.0,
        403
    );
    let mut perm = script("b", "notify(\"x\");");
    perm["permissions"] = json!({"may_command": true});
    assert_eq!(
        out(post(who(Role::Operator), perm.clone()).await).await.0,
        403
    );
    // admin: tutto
    assert_eq!(out(post(who(Role::Admin), perm).await).await.0, 201);
    // l'operator non modifica né cancella lo script con permessi
    let put_b = |p: Principal| {
        put(
            p,
            State(st.clone()),
            Path("b".into()),
            body(script("b", "notify(\"y\");")),
        )
    };
    assert_eq!(out(put_b(who(Role::Operator)).await).await.0, 403);
    assert_eq!(
        out(delete(who(Role::Operator), State(st.clone()), Path("b".into())).await)
            .await
            .0,
        403
    );
    // non accende (solo admin)
    for (role, code) in [(Role::Operator, 403), (Role::Admin, 200)] {
        let r = enable(who(role), State(st.clone()), Path("a".into())).await;
        assert_eq!(out(r).await.0, code);
    }
    // PUT dell'operator: lo script torna spento
    let (c, j) = out(put(
        who(Role::Operator),
        State(st.clone()),
        Path("a".into()),
        body(script("a", "notify(\"z\");")),
    )
    .await)
    .await;
    assert_eq!((c, j["enabled"].clone()), (200, json!(false)));
    // PUT che accende da operator: 403; l'admin accende
    let mut on = script("a", "notify(\"z\");");
    on["enabled"] = json!(true);
    assert_eq!(
        out(put(
            who(Role::Operator),
            State(st.clone()),
            Path("a".into()),
            body(on.clone())
        )
        .await)
        .await
        .0,
        403
    );
    let (_, j) = out(put(
        who(Role::Admin),
        State(st.clone()),
        Path("a".into()),
        body(on),
    )
    .await)
    .await;
    assert_eq!(j["enabled"], json!(true));
    // delete: operator su script senza permessi, 204 poi 404
    assert_eq!(
        out(delete(who(Role::Operator), State(st.clone()), Path("a".into())).await)
            .await
            .0,
        204
    );
    assert_eq!(
        out(get(who(Role::Viewer), State(st.clone()), Path("a".into())).await)
            .await
            .0,
        404
    );
}

#[tokio::test]
async fn sorgente_non_valido_e_check() {
    let st = state();
    let (c, _) = out(create(
        who(Role::Operator),
        State(st.clone()),
        body(script("e", "eval(\"1\");")),
    )
    .await)
    .await;
    assert_eq!(c, 400);
    let (c, _) = out(create(
        who(Role::Operator),
        State(st.clone()),
        body(json!({"id": "x"})),
    )
    .await)
    .await;
    assert_eq!(c, 400);
    let (c, j) = out(check(who(Role::Viewer), body(json!({"source": "let x = 1;"}))).await).await;
    assert_eq!((c, j["ok"].clone()), (200, json!(true)));
    let (c, j) = out(check(who(Role::Viewer), body(json!({"source": "eval(\"1\")"}))).await).await;
    assert_eq!((c, j["ok"].clone()), (200, json!(false)));
    let (_, j) = out(check(who(Role::Viewer), body(script("c", "let x = ;"))).await).await;
    assert_eq!(j["ok"], json!(false));
    let (_, j) = out(check(who(Role::Viewer), body(script("c", "let x = 1;"))).await).await;
    assert_eq!(j["ok"], json!(true));
    assert_eq!(
        out(check(who(Role::Viewer), body(json!({}))).await).await.0,
        400
    );
}

#[tokio::test]
async fn dry_run_runs_e_ciclo_infinito() {
    let st = state();
    for (id, src) in [
        ("n", "notify(\"avviso\", \"corpo\"); print(\"riga\");"),
        ("loop", "loop {}"),
    ] {
        // un ciclo infinito compila: lo ferma il tetto di tempo
        assert_eq!(
            out(create(
                who(Role::Operator),
                State(st.clone()),
                body(script(id, src))
            )
            .await)
            .await
            .0,
            201
        );
    }
    let run = |id: &str| dry_run(who(Role::Viewer), State(st.clone()), Path(id.into()));
    let (c, j) = out(run("n").await).await;
    assert_eq!(c, 200);
    assert_eq!(j["notices"][0]["title"], json!("avviso"));
    assert_eq!(j["log"], json!(["riga"]));
    assert!(j["error"].is_null(), "{j}");
    let t = Instant::now();
    let (c, j) = out(run("loop").await).await;
    assert_eq!(c, 200);
    assert!(
        j["error"].as_str().is_some_and(|e| e.contains("fermato")),
        "{j}"
    );
    assert!(t.elapsed() < Duration::from_secs(5));
    assert_eq!(out(run("nulla").await).await.0, 404);
    // il dry-run non scrive giri
    let r = runs(
        who(Role::Viewer),
        State(st.clone()),
        Path("n".into()),
        RawQuery(None),
    )
    .await;
    assert_eq!(out(r).await, (200, json!({"items": []})));
    st.store
        .lock()
        .unwrap()
        .insert_rule_run(&crate::store::RunRow {
            id: 0,
            ts: 1_000,
            rule_id: "script:n".into(),
            decision: "fire".into(),
            detail: "ok".into(),
            action_ids: vec![],
        })
        .unwrap();
    let r = runs(
        who(Role::Viewer),
        State(st.clone()),
        Path("n".into()),
        RawQuery(None),
    )
    .await;
    let (_, j) = out(r).await;
    assert_eq!(j["items"][0]["script_id"], json!("n"));
}
