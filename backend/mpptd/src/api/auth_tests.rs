//! Prove dell'autenticazione dall'API HTTP: JWKS servito davvero via HTTP su una porta effimera, chiavi finte.

use std::sync::{Arc, Mutex};

use axum::routing::get;
use axum::Router;
use serde_json::{json, Value};
use tokio::net::TcpListener;

use super::{router, AppState};
use crate::auth::jwks::{HttpSource, Jwks};
use crate::auth::jwt::Expect;
use crate::auth::Auth;
use crate::link::state::Link;
use crate::poll::unix_now;
use crate::store::Store;

const ISS: &str = "https://cancello.hestia.example/auth/v1";

async fn spawn(app: Router) -> String {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let a = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    format!("http://{a}")
}

struct Resp {
    status: u16,
    body: Value,
    www: Option<String>,
    ctype: String,
}

/// Richiesta bloccante con ureq, fuori dal runtime.
async fn call(
    method: &'static str,
    url: String,
    bearer: Option<String>,
    body: Option<Value>,
) -> Resp {
    tokio::task::spawn_blocking(move || {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let auth = bearer.map(|b| format!("Bearer {b}"));
        let with = |r: ureq::RequestBuilder<ureq::typestate::WithoutBody>| match &auth {
            Some(a) => r.header("Authorization", a),
            None => r,
        };
        let withb = |r: ureq::RequestBuilder<ureq::typestate::WithBody>| match &auth {
            Some(a) => r.header("Authorization", a),
            None => r,
        };
        let b = body.map(|v| v.to_string()).unwrap_or_default();
        let res = match method {
            "GET" => with(agent.get(&url)).call(),
            "DELETE" => with(agent.delete(&url)).call(),
            "POST" => withb(agent.post(&url)).send(b.as_str()),
            "PUT" => withb(agent.put(&url)).send(b.as_str()),
            _ => unreachable!(),
        }
        .unwrap();
        let h = |n: &str| {
            res.headers()
                .get(n)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        let (www, ctype) = (h("www-authenticate"), h("content-type").unwrap_or_default());
        let status = res.status().as_u16();
        let text = res.into_body().read_to_string().unwrap();
        Resp {
            status,
            body: serde_json::from_str(&text).unwrap_or(Value::Null),
            www,
            ctype,
        }
    })
    .await
    .unwrap()
}

struct Api {
    base: String,
    k1: p256::ecdsa::SigningKey,
}

impl Api {
    async fn start() -> Self {
        let k1 = crate::auth::tests::key(1);
        let doc = crate::auth::tests::jwks_doc(&[("k1", &k1)]);
        let jwks = spawn(Router::new().route(
            "/auth/v1/.well-known/jwks.json",
            get(move || {
                let d = doc.clone();
                async move { d }
            }),
        ))
        .await;
        let expect = Expect {
            issuer: ISS.into(),
            audience: "authenticated".into(),
        };
        let source = HttpSource::new(&format!("{jwks}/auth/v1/.well-known/jwks.json"));
        let auth = Auth::new(
            Some((expect, Jwks::new(Box::new(source), 30))),
            Some("admin-sub".into()),
            true,
        );
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let st = AppState {
            link: Arc::new(Link::new()),
            poller: Arc::new(Mutex::new(None)),
            store: store.clone(),
            tz: "Europe/Rome".into(),
            started: unix_now(),
            auth: Arc::new(auth),
            notifier: Arc::new(
                crate::notify::Notifier::new(store.clone(), Default::default()).unwrap(),
            ),
            events: crate::events::Hub::new(),
            control: Default::default(),
        };
        Self {
            base: spawn(router(st)).await,
            k1,
        }
    }

    fn jwt(&self, sub: &str) -> String {
        let now = unix_now();
        let c = json!({"iss": ISS, "aud": "authenticated", "sub": sub, "exp": now + 600, "iat": now, "aal": "aal1",
            "amr": [{"method": "password", "timestamp": now}]});
        crate::auth::tests::token("k1", &self.k1, &c)
    }

    async fn req(
        &self,
        m: &'static str,
        path: &str,
        bearer: Option<&str>,
        body: Option<Value>,
    ) -> Resp {
        call(
            m,
            format!("{}{path}", self.base),
            bearer.map(str::to_owned),
            body,
        )
        .await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn auth_http_me_members_tokens() {
    let api = Api::start().await;
    let admin = api.jwt("admin-sub");

    // Senza token: 401 problem+json con WWW-Authenticate; /health e /meta restano aperti.
    let r = api.req("GET", "/api/v1/me", None, None).await;
    assert_eq!(r.status, 401);
    assert_eq!(r.www.as_deref(), Some("Bearer"));
    assert!(r.ctype.starts_with("application/problem+json"));
    assert_eq!(api.req("GET", "/health", None, None).await.status, 200);
    assert_eq!(api.req("GET", "/api/v1/meta", None, None).await.status, 200);

    // Firma sbagliata: 401.
    let forged = crate::auth::tests::token(
        "k1",
        &crate::auth::tests::key(9),
        &json!({"iss": ISS, "aud": "authenticated", "sub": "admin-sub", "exp": unix_now() + 600}),
    );
    assert_eq!(
        api.req("GET", "/api/v1/me", Some(&forged), None)
            .await
            .status,
        401
    );

    // Admin dalla configurazione, JWKS letto via HTTP.
    let r = api.req("GET", "/api/v1/me", Some(&admin), None).await;
    assert_eq!(r.status, 200, "{:?}", r.body);
    assert_eq!(r.body["role"], "admin");
    assert_eq!(r.body["kind"], "user");

    // Utente sconosciuto: /me sì (senza ruolo), /members no.
    let luca = api.jwt("luca");
    let r = api.req("GET", "/api/v1/me", Some(&luca), None).await;
    assert_eq!((r.status, r.body["role"].clone()), (200, Value::Null));
    assert_eq!(
        api.req("GET", "/api/v1/members", Some(&luca), None)
            .await
            .status,
        403
    );

    // L'admin lo aggiunge viewer: ancora 403 su /members (serve admin).
    let r = api
        .req(
            "PUT",
            "/api/v1/members",
            Some(&admin),
            Some(json!({"sub": "luca", "role": "viewer", "label": "Luca"})),
        )
        .await;
    assert_eq!(r.status, 200, "{:?}", r.body);
    assert_eq!(
        api.req("GET", "/api/v1/me", Some(&luca), None).await.body["role"],
        "viewer"
    );
    let r = api.req("GET", "/api/v1/members", Some(&luca), None).await;
    assert_eq!(r.status, 403);
    assert!(r.body["detail"].as_str().unwrap().contains("admin"));
    let r = api.req("GET", "/api/v1/members", Some(&admin), None).await;
    assert_eq!(r.body["members"][0]["added_by"], "admin-sub");

    // Il sub di configurazione non si tocca; ruolo non valido; rimozione.
    let bad = |b: Value| api.req("PUT", "/api/v1/members", Some(&admin), Some(b));
    assert_eq!(
        bad(json!({"sub": "admin-sub", "role": null})).await.status,
        409
    );
    assert_eq!(bad(json!({"sub": "x", "role": "root"})).await.status, 400);
    assert_eq!(bad(json!({"sub": "x"})).await.status, 400);
    assert_eq!(bad(json!({"sub": "luca", "role": null})).await.status, 204);
    assert_eq!(bad(json!({"sub": "luca", "role": null})).await.status, 404);
    assert_eq!(
        api.req("GET", "/api/v1/me", Some(&luca), None).await.body["role"],
        Value::Null
    );

    // Token macchina: mai admin; creato, usato, elencato senza il segreto, revocato.
    let r = api
        .req(
            "POST",
            "/api/v1/tokens",
            Some(&admin),
            Some(json!({"name": "iris", "role": "admin"})),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = api
        .req(
            "POST",
            "/api/v1/tokens",
            Some(&admin),
            Some(json!({"name": "iris", "role": "viewer", "ttl_days": 30})),
        )
        .await;
    assert_eq!(r.status, 201, "{:?}", r.body);
    let tok = r.body["token"].as_str().unwrap().to_owned();
    let id = r.body["id"].as_i64().unwrap();
    let r = api.req("GET", "/api/v1/me", Some(&tok), None).await;
    assert_eq!(
        (r.body["kind"].as_str(), r.body["role"].as_str()),
        (Some("token"), Some("viewer"))
    );
    // Un token viewer non crea token.
    let r = api
        .req(
            "POST",
            "/api/v1/tokens",
            Some(&tok),
            Some(json!({"name": "x", "role": "viewer"})),
        )
        .await;
    assert_eq!(r.status, 403);
    let r = api.req("GET", "/api/v1/tokens", Some(&admin), None).await;
    assert!(!r.body.to_string().contains(&tok));
    assert_eq!(r.body["tokens"][0]["name"], "iris");
    assert_eq!(
        api.req(
            "DELETE",
            &format!("/api/v1/tokens/{id}"),
            Some(&admin),
            None
        )
        .await
        .status,
        204
    );
    assert_eq!(
        api.req(
            "DELETE",
            &format!("/api/v1/tokens/{id}"),
            Some(&admin),
            None
        )
        .await
        .status,
        404
    );
    assert_eq!(
        api.req("DELETE", "/api/v1/tokens/abc", Some(&admin), None)
            .await
            .status,
        400
    );
    assert_eq!(
        api.req("GET", "/api/v1/me", Some(&tok), None).await.status,
        401
    );
}
