use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{json, Value};

use super::jwks::{Jwks, Source};
use super::jwt::Expect;
use super::*;
use crate::store::Store;

pub const ISS: &str = "https://cancello.hestia.example/auth/v1";
pub const NOW: i64 = 1_800_000_000;

pub fn key(seed: u8) -> SigningKey {
    SigningKey::from_slice(&[seed; 32]).unwrap()
}

pub fn jwk(kid: &str, k: &SigningKey) -> Value {
    let p = k.verifying_key().to_encoded_point(false);
    json!({"kty": "EC", "crv": "P-256", "use": "sig", "alg": "ES256", "kid": kid,
        "x": URL_SAFE_NO_PAD.encode(p.x().unwrap()), "y": URL_SAFE_NO_PAD.encode(p.y().unwrap())})
}

pub fn jwks_doc(keys: &[(&str, &SigningKey)]) -> String {
    json!({"keys": keys.iter().map(|(kid, k)| jwk(kid, k)).collect::<Vec<_>>()}).to_string()
}

fn b64(v: &Value) -> String {
    URL_SAFE_NO_PAD.encode(v.to_string())
}

pub fn sign_raw(header: &Value, claims: &Value, k: &SigningKey) -> String {
    let msg = format!("{}.{}", b64(header), b64(claims));
    let sig: Signature = k.sign(msg.as_bytes());
    format!("{msg}.{}", URL_SAFE_NO_PAD.encode(sig.to_bytes()))
}

pub fn claims(sub: &str) -> Value {
    json!({"iss": ISS, "aud": "authenticated", "sub": sub, "exp": NOW + 3600, "iat": NOW - 10, "aal": "aal1",
        "amr": [{"method": "password", "timestamp": NOW - 10}]})
}

pub fn token(kid: &str, k: &SigningKey, claims: &Value) -> String {
    sign_raw(
        &json!({"alg": "ES256", "typ": "JWT", "kid": kid}),
        claims,
        k,
    )
}

/// JWKS finto: documento modificabile e conteggio delle letture.
#[derive(Clone)]
pub struct Fake {
    pub doc: Arc<Mutex<Result<String, String>>>,
    pub fetches: Arc<AtomicUsize>,
}

impl Fake {
    pub fn new(doc: String) -> Self {
        Self {
            doc: Arc::new(Mutex::new(Ok(doc))),
            fetches: Arc::default(),
        }
    }
    fn set(&self, d: Result<String, String>) {
        *self.doc.lock().unwrap() = d;
    }
    fn count(&self) -> usize {
        self.fetches.load(Ordering::SeqCst)
    }
}

impl Source for Fake {
    fn fetch(&self) -> Result<String, String> {
        self.fetches.fetch_add(1, Ordering::SeqCst);
        self.doc.lock().unwrap().clone()
    }
}

pub fn auth_with(fake: &Fake, refetch: i64) -> Auth {
    let expect = Expect {
        issuer: ISS.into(),
        audience: "authenticated".into(),
    };
    Auth::new(
        Some((expect, Jwks::new(Box::new(fake.clone()), refetch))),
        Some("admin-sub".into()),
        true,
    )
}

fn store() -> SharedStore {
    Arc::new(Mutex::new(Store::open_in_memory().unwrap()))
}

fn bearer(t: &str) -> String {
    format!("Bearer {t}")
}

struct Env {
    fake: Fake,
    auth: Auth,
    store: SharedStore,
    k1: SigningKey,
}

fn env() -> Env {
    let k1 = key(1);
    let fake = Fake::new(jwks_doc(&[("k1", &k1)]));
    Env {
        auth: auth_with(&fake, 30),
        fake,
        store: store(),
        k1,
    }
}

impl Env {
    fn check(&self, t: &str) -> Result<Principal, AuthError> {
        self.auth.authenticate(&self.store, Some(&bearer(t)), NOW)
    }
    fn rejected(&self, t: &str, why: &str) {
        match self.check(t) {
            Err(AuthError::Unauthenticated(d)) => {
                assert!(d.contains(why), "{d} non contiene {why}")
            }
            other => panic!("atteso rifiuto «{why}», ottenuto {other:?}"),
        }
    }
}

#[test]
fn admin_sub_from_config_is_admin() {
    let e = env();
    let p = e.check(&token("k1", &e.k1, &claims("admin-sub"))).unwrap();
    assert_eq!(p.role, Some(Role::Admin));
    assert_eq!(p.actor(), "admin-sub");
    p.require(Role::Admin).unwrap();
}

#[test]
fn expired_token_rejected_within_leeway_accepted() {
    let e = env();
    let mut c = claims("admin-sub");
    c["exp"] = json!(NOW - jwt::LEEWAY_S - 1);
    e.rejected(&token("k1", &e.k1, &c), "scaduto");
    c["exp"] = json!(NOW - 5);
    assert!(e.check(&token("k1", &e.k1, &c)).is_ok());
    c.as_object_mut().unwrap().remove("exp");
    e.rejected(&token("k1", &e.k1, &c), "manca exp");
}

#[test]
fn not_yet_valid_rejected() {
    let e = env();
    let mut c = claims("admin-sub");
    c["nbf"] = json!(NOW + 600);
    e.rejected(&token("k1", &e.k1, &c), "non ancora valido");
}

#[test]
fn wrong_signature_rejected() {
    let e = env();
    // Firmato da un'altra chiave col kid di k1.
    e.rejected(&token("k1", &key(2), &claims("admin-sub")), "firma");
    // Attestazioni cambiate dopo la firma.
    let t = token("k1", &e.k1, &claims("someone"));
    let mut parts: Vec<&str> = t.split('.').collect();
    let forged = b64(&claims("admin-sub"));
    parts[1] = &forged;
    e.rejected(&parts.join("."), "firma");
}

#[test]
fn alg_none_and_hs256_rejected() {
    let e = env();
    let body = b64(&claims("admin-sub"));
    let none = format!("{}.{body}.", b64(&json!({"alg": "none", "kid": "k1"})));
    e.rejected(&none, "algoritmo");
    let hs = format!(
        "{}.{body}.{}",
        b64(&json!({"alg": "HS256", "kid": "k1"})),
        URL_SAFE_NO_PAD.encode([0u8; 32])
    );
    e.rejected(&hs, "algoritmo");
    let lower = sign_raw(
        &json!({"alg": "es256", "kid": "k1"}),
        &claims("admin-sub"),
        &e.k1,
    );
    e.rejected(&lower, "algoritmo");
}

#[test]
fn malformed_tokens_rejected() {
    let e = env();
    e.rejected(
        &sign_raw(&json!({"alg": "ES256"}), &claims("admin-sub"), &e.k1),
        "manca kid",
    );
    e.rejected("abc", "intestazione");
    let t = token("k1", &e.k1, &claims("admin-sub"));
    e.rejected(&format!("{t}.x"), "tre parti");
    e.rejected(&"a".repeat(9000), "troppo lungo");
    let crit = sign_raw(
        &json!({"alg": "ES256", "kid": "k1", "crit": ["x"]}),
        &claims("admin-sub"),
        &e.k1,
    );
    e.rejected(&crit, "crit");
    let mut c = claims("");
    e.rejected(&token("k1", &e.k1, &c), "manca sub");
    c["sub"] = json!(5);
    e.rejected(&token("k1", &e.k1, &c), "manca sub");
}

#[test]
fn issuer_and_audience_checked() {
    let e = env();
    let mut c = claims("admin-sub");
    c["iss"] = json!("https://altro.example");
    e.rejected(&token("k1", &e.k1, &c), "emittente");
    let mut c = claims("admin-sub");
    c["aud"] = json!("anon");
    e.rejected(&token("k1", &e.k1, &c), "destinatario");
    c["aud"] = json!(["x", "authenticated"]);
    assert!(e.check(&token("k1", &e.k1, &c)).is_ok());
    c.as_object_mut().unwrap().remove("aud");
    e.rejected(&token("k1", &e.k1, &c), "destinatario");
}

#[test]
fn unknown_sub_has_no_role() {
    let e = env();
    let p = e
        .check(&token("k1", &e.k1, &claims("sconosciuto")))
        .unwrap();
    assert_eq!(p.role, None);
    assert!(matches!(
        p.require(Role::Viewer),
        Err(AuthError::Forbidden("no_role", _))
    ));
}

#[test]
fn member_role_and_insufficient_role() {
    let e = env();
    e.store
        .lock()
        .unwrap()
        .member_put(&crate::store::Member {
            sub: "luca".into(),
            role: "viewer".into(),
            label: None,
            added_by: "admin-sub".into(),
            added_at: NOW,
        })
        .unwrap();
    let p = e.check(&token("k1", &e.k1, &claims("luca"))).unwrap();
    assert_eq!(p.role, Some(Role::Viewer));
    p.require(Role::Viewer).unwrap();
    match p.require(Role::Operator) {
        Err(AuthError::Forbidden("role", d)) => assert!(d.contains("operator")),
        other => panic!("{other:?}"),
    }
}

#[test]
fn rotation_refetches_on_unknown_kid() {
    let e = env();
    let k2 = key(2);
    assert!(e.check(&token("k1", &e.k1, &claims("admin-sub"))).is_ok());
    assert_eq!(e.fake.count(), 1);
    // Hestia ruota: k2 nuova, k1 ancora pubblicata finché i suoi token scadono.
    e.fake.set(Ok(jwks_doc(&[("k1", &e.k1), ("k2", &k2)])));
    // Primo kid ignoto dentro la finestra di 30 s: niente rilettura.
    e.rejected(
        &token("k2", &k2, &claims("admin-sub")),
        "chiave sconosciuta",
    );
    assert_eq!(e.fake.count(), 1);
    let later = |t: &str| e.auth.authenticate(&e.store, Some(&bearer(t)), NOW + 31);
    assert!(later(&token("k2", &k2, &claims("admin-sub"))).is_ok());
    assert_eq!(e.fake.count(), 2);
    // Un kid inventato non fa rileggere a ogni richiesta.
    for _ in 0..5 {
        assert!(later(&token("k9", &k2, &claims("admin-sub"))).is_err());
    }
    assert_eq!(e.fake.count(), 2);
}

#[test]
fn failed_fetch_keeps_old_keys_and_stale_keys_are_refreshed() {
    let e = env();
    let t = token("k1", &e.k1, &claims("admin-sub"));
    assert!(e.check(&t).is_ok());
    e.fake.set(Err("Hestia spento".into()));
    let at = |n: i64| e.auth.authenticate(&e.store, Some(&bearer(&t)), n);
    // Oltre l'ora si rilegge; la lettura fallisce ma k1 resta valida.
    assert!(at(NOW + jwks::MAX_AGE_S).is_ok());
    assert_eq!(e.fake.count(), 2);
    // k1 ritirata dal JWKS: dopo la rilettura successiva non vale più.
    e.fake.set(Ok(jwks_doc(&[("k2", &key(2))])));
    let mut c = claims("admin-sub");
    c["exp"] = json!(NOW + 3 * 3600);
    let t = token("k1", &e.k1, &c);
    assert!(e
        .auth
        .authenticate(&e.store, Some(&bearer(&t)), NOW + jwks::MAX_AGE_S + 31)
        .is_err());
}

#[test]
fn jwks_parse_skips_foreign_keys() {
    let k = key(1);
    let mut doc: Value = serde_json::from_str(&jwks_doc(&[("ok", &k)])).unwrap();
    let mut rsa = jwk("rsa", &k);
    rsa["kty"] = json!("RSA");
    let mut enc = jwk("enc", &k);
    enc["use"] = json!("enc");
    let mut short = jwk("short", &k);
    short["x"] = json!("AAAA");
    let mut off = jwk("off", &k);
    off["y"] = json!(URL_SAFE_NO_PAD.encode([1u8; 32]));
    for j in [rsa, enc, short, off] {
        doc["keys"].as_array_mut().unwrap().push(j);
    }
    let keys = jwks::parse(&doc.to_string()).unwrap();
    assert_eq!(keys.keys().collect::<Vec<_>>(), vec!["ok"]);
    assert!(jwks::parse("{}").is_err());
}

#[test]
fn missing_or_wrong_header_rejected() {
    let e = env();
    for h in [
        None,
        Some(""),
        Some("Basic abc"),
        Some("Bearer "),
        Some("bearer x"),
    ] {
        assert!(matches!(
            e.auth.authenticate(&e.store, h, NOW),
            Err(AuthError::Unauthenticated(_))
        ));
    }
}

#[test]
fn jwt_disabled_accepts_only_machine_tokens() {
    let e = env();
    let a = Auth::new(None, Some("admin-sub".into()), true);
    let t = token("k1", &e.k1, &claims("admin-sub"));
    assert!(matches!(
        a.authenticate(&e.store, Some(&bearer(&t)), NOW),
        Err(AuthError::Unauthenticated(d)) if d.contains("non configurato")
    ));
}

#[test]
fn machine_tokens_hashed_expiring_never_admin() {
    let e = env();
    let (t, h) = new_token();
    assert!(t.starts_with(TOKEN_PREFIX) && t.len() > 40);
    assert_eq!(h, token_hash(&t));
    assert_ne!(new_token().0, t);
    let s = e.store.lock().unwrap();
    let id = s
        .token_insert("iris", "viewer", &h, "admin-sub", NOW, Some(NOW + 100))
        .unwrap();
    let (ta, ha) = new_token();
    s.token_insert("forzato", "admin", &ha, "admin-sub", NOW, None)
        .unwrap();
    drop(s);

    let p = e.check(&t).unwrap();
    assert_eq!(
        p.identity,
        Identity::Token {
            id,
            name: "iris".into()
        }
    );
    assert_eq!(p.role, Some(Role::Viewer));
    assert_eq!(p.actor(), format!("token:{id}"));
    assert_eq!(
        e.store.lock().unwrap().tokens().unwrap()[0].last_used,
        Some(NOW)
    );
    // Scaduto, sconosciuto.
    assert!(e
        .auth
        .authenticate(&e.store, Some(&bearer(&t)), NOW + 100)
        .is_err());
    e.rejected("mppt_inventato", "token sconosciuto");
    // Un ruolo admin finito nell'archivio non vale per un token.
    assert_eq!(e.check(&ta).unwrap().role, None);
    // Nell'archivio solo l'hash.
    let all = e.store.lock().unwrap().tokens().unwrap();
    assert!(all.iter().all(|x| x.name != t));
}

#[test]
fn recent_access_and_aal2_for_dangerous_actions() {
    let e = env();
    let mut c = claims("admin-sub");
    c["aal"] = json!("aal2");
    let p = e.check(&token("k1", &e.k1, &c)).unwrap();
    p.require_recent(Role::Admin, NOW, true).unwrap();
    assert!(p
        .require_recent(Role::Admin, NOW + RECENT_S + 11, true)
        .is_err());

    let weak = e.check(&token("k1", &e.k1, &claims("admin-sub"))).unwrap();
    match weak.require_recent(Role::Admin, NOW, true) {
        Err(AuthError::Forbidden("aal2", d)) => assert!(d.contains("aal2")),
        other => panic!("{other:?}"),
    }
    weak.require_recent(Role::Admin, NOW, false).unwrap();

    c.as_object_mut().unwrap().remove("amr");
    let no_amr = e.check(&token("k1", &e.k1, &c)).unwrap();
    assert!(no_amr.require_recent(Role::Admin, NOW, false).is_err());

    let tok = Principal {
        identity: Identity::Token {
            id: 1,
            name: "x".into(),
        },
        role: Some(Role::Operator),
    };
    assert!(tok.require_recent(Role::Operator, NOW, false).is_err());
}

/// Un token rinnovato col refresh ha `iat` nuovo ma `amr` dell'accesso: non è un accesso recente (caso 3 di
/// docs/contratto-hestia-2026-12-13.md). Il TOTP verificato dopo rende recente la sessione.
#[test]
fn refreshed_token_is_not_recent_access() {
    let e = env();
    let login = NOW - 3600;
    let mut c = claims("admin-sub");
    c["iat"] = json!(NOW);
    c["amr"] = json!([{"method": "password", "timestamp": login}]);
    let p = e.check(&token("k1", &e.k1, &c)).unwrap();
    match p.require_recent(Role::Admin, NOW, false) {
        Err(AuthError::Forbidden("recent", _)) => {}
        other => panic!("{other:?}"),
    }
    // Metodi che non provano la persona (codice per email, OAuth, anonimo) non contano.
    c["amr"] = json!([{"method": "otp", "timestamp": NOW}, {"method": "oauth", "timestamp": NOW},
        {"method": "password", "timestamp": login}]);
    let p = e.check(&token("k1", &e.k1, &c)).unwrap();
    assert!(p.require_recent(Role::Admin, NOW, false).is_err());
    // TOTP appena verificato (Hestia mette per prima la voce più recente): recente.
    c["amr"] = json!([{"method": "totp", "timestamp": NOW - 5}, {"method": "password", "timestamp": login}]);
    c["aal"] = json!("aal2");
    let p = e.check(&token("k1", &e.k1, &c)).unwrap();
    p.require_recent(Role::Admin, NOW, true).unwrap();
}

#[test]
fn demo_admin_token_only_in_demo() {
    use crate::demo::DEMO_ADMIN_TOKEN;
    let s = store();
    let h = bearer(DEMO_ADMIN_TOKEN);
    // Fuori dalla demo il token non esiste: nessun hash nell'archivio, 401.
    let prod = Auth::new(None, None, true);
    assert!(matches!(
        prod.authenticate(&s, Some(&h), NOW),
        Err(AuthError::Unauthenticated(_))
    ));
    // In demo: admin con accesso recente e aal2, anche per le azioni critical.
    let p = Auth::new(None, None, true)
        .with_demo_admin()
        .authenticate(&s, Some(&h), NOW)
        .unwrap();
    assert_eq!(p.role, Some(Role::Admin));
    p.require_recent(Role::Admin, NOW, true).unwrap();
    assert!(matches!(
        Auth::new(None, None, true).with_demo_admin().authenticate(
            &s,
            Some(&bearer("mppt_demo-admin-altro")),
            NOW
        ),
        Err(AuthError::Unauthenticated(_))
    ));
}
