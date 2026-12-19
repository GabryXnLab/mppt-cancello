//! `GET /alerts` (viewer), `POST /alerts/{id}/ack` (operator) e `POST /notify/test` (admin), ARCHITETTURA §5
//! gruppo avvisi.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::notify::alert_json;
use crate::poll::unix_now;

const ALERTS_LIMIT: u32 = 200;

/// Prima gli avvisi aperti, poi i rientrati (i più recenti in testa).
pub async fn alerts(State(st): State<AppState>, p: Principal) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let rows = st
        .store
        .lock()
        .map_err(|_| "archivio avvelenato".to_string())
        .and_then(|s| s.alerts(ALERTS_LIMIT).map_err(|e| e.to_string()));
    match rows {
        Ok(r) => {
            Json(json!({"alerts": r.iter().map(alert_json).collect::<Vec<_>>()})).into_response()
        }
        Err(e) => problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", &e),
    }
}

/// Presa visione: registra attore e istante e pubblica l'evento `alert` `ack`; ripetuta non cambia nulla.
pub async fn ack(p: Principal, State(st): State<AppState>, Path(id): Path<String>) -> Response {
    if let Err(e) = p.require(Role::Operator) {
        return e.into();
    }
    let Ok(id) = id.parse::<i64>() else {
        return problem(
            StatusCode::BAD_REQUEST,
            "richiesta non valida",
            "id dell'avviso: un intero",
        );
    };
    match st.notifier.ack(id, &p.actor(), unix_now()) {
        Ok(Some(a)) => Json(alert_json(&a)).into_response(),
        Ok(None) => problem(
            StatusCode::NOT_FOUND,
            "avviso inesistente",
            &format!("nessun avviso con id {id}"),
        ),
        Err(e) => problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", &e),
    }
}

/// Manda un messaggio di prova su ogni canale; l'esito è per canale, con gli errori già senza segreti.
pub async fn test(State(st): State<AppState>, p: Principal) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    if st.notifier.channels().is_empty() {
        return problem(
            StatusCode::CONFLICT,
            "nessun canale",
            "nessun canale di notifica configurato",
        );
    }
    let n = st.notifier.clone();
    let res = tokio::task::spawn_blocking(move || n.test()).await;
    match res {
        Ok(d) => {
            let ok = d.iter().all(|x| x.error.is_none());
            let channels: Vec<Value> = d
                .iter()
                .map(|x| json!({"channel": x.channel, "ok": x.error.is_none(), "error": x.error}))
                .collect();
            Json(json!({"ok": ok, "channels": channels})).into_response()
        }
        Err(e) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "errore interno",
            &e.to_string(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::{router, AppState};
    use crate::auth::jwks::{Jwks, Source};
    use crate::auth::jwt::Expect;
    use crate::auth::Auth;
    use crate::link::state::Link;
    use crate::notify::{Notice, Notifier, NotifyConfig, Priority};
    use crate::poll::unix_now;
    use crate::store::Store;

    struct Doc(String);
    impl Source for Doc {
        fn fetch(&self) -> Result<String, String> {
            Ok(self.0.clone())
        }
    }

    fn get(url: &str, bearer: &str, post: bool) -> (u16, serde_json::Value) {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let h = format!("Bearer {bearer}");
        let mut r = if post {
            agent.post(url).header("Authorization", &h).send("{}")
        } else {
            agent.get(url).header("Authorization", &h).call()
        }
        .unwrap();
        let s = r.status().as_u16();
        let t = r.body_mut().read_to_string().unwrap();
        (s, serde_json::from_str(&t).unwrap_or_default())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn notify_api_alerts_and_test_roles() {
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let (viewer, hash) = crate::auth::new_token();
        store
            .lock()
            .unwrap()
            .token_insert("v", "viewer", &hash, "t", unix_now(), None)
            .unwrap();
        let k = crate::auth::tests::key(1);
        let admin = crate::auth::tests::token(
            "k1",
            &k,
            &serde_json::json!({"iss": "https://h.example/auth/v1", "aud": "authenticated",
                "sub": "admin-sub", "exp": unix_now() + 600, "iat": unix_now(), "aal": "aal1",
                "amr": [{"method": "password", "timestamp": unix_now()}]}),
        );
        let jwt = (
            Expect {
                issuer: "https://h.example/auth/v1".into(),
                audience: "authenticated".into(),
            },
            Jwks::new(
                Box::new(Doc(crate::auth::tests::jwks_doc(&[("k1", &k)]))),
                30,
            ),
        );
        let notifier = Arc::new(Notifier::new(store.clone(), NotifyConfig::default()).unwrap());
        notifier
            .send(&Notice {
                key: "k".into(),
                priority: Priority::High,
                title: "T".into(),
                body: "B".into(),
            })
            .unwrap();
        let st = AppState {
            link: Arc::new(Link::new()),
            poller: Arc::new(Mutex::new(None)),
            store,
            tz: "Europe/Rome".into(),
            started: unix_now(),
            auth: Arc::new(Auth::new(Some(jwt), Some("admin-sub".into()), true)),
            notifier,
            events: crate::events::Hub::new(),
            control: Default::default(),
        };
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let app = router(st);
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        let r = tokio::task::spawn_blocking(move || {
            (
                get(&format!("{base}/api/v1/alerts"), &viewer, false),
                get(&format!("{base}/api/v1/notify/test"), &viewer, true).0,
                get(&format!("{base}/api/v1/notify/test"), &admin, true).0,
            )
        })
        .await
        .unwrap();
        assert_eq!(r.0 .0, 200);
        let a = &r.0 .1["alerts"][0];
        assert_eq!(
            (
                a["key"].as_str(),
                a["state"].as_str(),
                a["repeats"].as_i64()
            ),
            (Some("k"), Some("open"), Some(1))
        );
        assert_eq!(r.1, 403);
        assert_eq!(
            r.2, 409,
            "senza canali il test dice che non c'è nulla da provare"
        );
    }

    /// be-78: la conferma registra l'attore e pubblica `ack`; `/state` mostra gli avvisi aperti.
    #[tokio::test]
    async fn ack_records_actor_and_state_lists_open() {
        use super::super::actions::tests::{operator, out};
        use super::super::read;
        use crate::auth::{Identity, Principal, Role};
        use axum::extract::{Path, State};

        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let hub = crate::events::Hub::new();
        let notifier = Arc::new(
            Notifier::new(store.clone(), NotifyConfig::default())
                .unwrap()
                .with_events(hub.clone()),
        );
        let n = |key: &str| Notice {
            key: key.into(),
            priority: Priority::High,
            title: "T".into(),
            body: "B".into(),
        };
        notifier.send_at(&n("aperto"), 1000).unwrap();
        notifier.send_at(&n("chiuso"), 1000).unwrap();
        notifier.resolve_at("chiuso", 1100).unwrap();
        let st = AppState {
            link: Arc::new(Link::new()),
            poller: Arc::default(),
            store,
            tz: "Europe/Rome".into(),
            started: unix_now(),
            auth: Arc::new(Auth::new(None, None, true)),
            notifier,
            events: hub.clone(),
            control: Default::default(),
        };
        let viewer = Principal {
            identity: Identity::Token {
                id: 2,
                name: "v".into(),
            },
            role: Some(Role::Viewer),
        };

        let (c, s) = out(read::state(viewer.clone(), State(st.clone())).await).await;
        assert_eq!(c, 200);
        let open = s["alerts"].as_array().unwrap();
        assert_eq!(open.len(), 1, "solo gli aperti: {s}");
        assert_eq!(open[0]["key"], "aperto");
        let id = open[0]["id"].as_i64().unwrap();

        let ack = |p: Principal, id: String| super::ack(p, State(st.clone()), Path(id));
        assert_eq!(out(ack(viewer, id.to_string()).await).await.0, 403);
        let before = hub.latest();
        let (c, a) = out(ack(operator(), id.to_string()).await).await;
        assert_eq!(c, 200);
        assert_eq!(a["acked_by"], "token:1");
        assert!(a["acked_at"].as_i64().is_some());
        let ev = hub.since(before).events;
        assert_eq!(ev.len(), 1);
        let v: serde_json::Value = serde_json::from_str(&ev[0].data).unwrap();
        assert_eq!(
            (v["kind"].as_str(), v["alert"]["id"].as_i64()),
            (Some("ack"), Some(id))
        );
        let (c, again) = out(ack(operator(), id.to_string()).await).await;
        assert_eq!((c, &again), (200, &a), "idempotente");
        assert_eq!(hub.latest(), before + 1, "nessun evento in più");
        assert_eq!(out(ack(operator(), "999".into()).await).await.0, 404);
        assert_eq!(out(ack(operator(), "x".into()).await).await.0, 400);

        let (_, s) = out(read::state(operator(), State(st.clone())).await).await;
        assert_eq!(s["alerts"][0]["acked_by"], "token:1");
    }
}
