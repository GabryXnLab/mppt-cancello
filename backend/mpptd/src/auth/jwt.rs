//! Verifica di un JWT di Hestia: solo ES256 (l'algoritmo è fisso nel codice, mai letto dal token), `kid` obbligatorio,
//! `iss`/`aud`/`exp`/`nbf` con una tolleranza d'orologio.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde_json::Value;

/// Oltre questa lunghezza un token non si decodifica neppure.
const MAX_LEN: usize = 8192;
/// Tolleranza d'orologio su `exp` e `nbf`.
pub const LEEWAY_S: i64 = 60;
/// Metodi di `amr` che provano un accesso fatto dalla persona (password, TOTP, passkey). Un refresh non aggiunge voci:
/// il loro `timestamp` resta quello dell'accesso, mentre `iat` si rinnova a ogni refresh.
const FRESH_METHODS: [&str; 3] = ["password", "totp", "webauthn"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Claims {
    pub sub: String,
    pub iat: Option<i64>,
    /// Ultimo accesso fatto dalla persona: il `timestamp` più recente fra le voci di `amr` in `FRESH_METHODS`.
    pub auth_at: Option<i64>,
    pub aal: Option<String>,
}

/// Ciò che il server si aspetta dal token.
#[derive(Debug, Clone)]
pub struct Expect {
    pub issuer: String,
    pub audience: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JwtError {
    Malformed(&'static str),
    Alg,
    UnknownKid(String),
    Signature,
    Issuer,
    Audience,
    Expired,
    NotYetValid,
}

impl std::fmt::Display for JwtError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Malformed(w) => write!(f, "token malformato: {w}"),
            Self::Alg => f.write_str("algoritmo non ammesso (solo ES256)"),
            Self::UnknownKid(k) => write!(f, "chiave sconosciuta: {k}"),
            Self::Signature => f.write_str("firma non valida"),
            Self::Issuer => f.write_str("emittente sbagliato"),
            Self::Audience => f.write_str("destinatario sbagliato"),
            Self::Expired => f.write_str("token scaduto"),
            Self::NotYetValid => f.write_str("token non ancora valido"),
        }
    }
}

fn part(s: &str, what: &'static str) -> Result<Vec<u8>, JwtError> {
    URL_SAFE_NO_PAD
        .decode(s)
        .map_err(|_| JwtError::Malformed(what))
}

fn json(bytes: &[u8], what: &'static str) -> Result<serde_json::Map<String, Value>, JwtError> {
    match serde_json::from_slice(bytes) {
        Ok(Value::Object(m)) => Ok(m),
        _ => Err(JwtError::Malformed(what)),
    }
}

/// Intestazione già controllata: restituisce il `kid` da cercare nel JWKS.
pub fn header_kid(token: &str) -> Result<String, JwtError> {
    if token.len() > MAX_LEN {
        return Err(JwtError::Malformed("troppo lungo"));
    }
    let head = token.split('.').next().unwrap_or_default();
    let h = json(&part(head, "intestazione")?, "intestazione")?;
    if h.get("alg").and_then(Value::as_str) != Some("ES256") {
        return Err(JwtError::Alg);
    }
    if h.contains_key("crit") {
        return Err(JwtError::Malformed("crit non supportato"));
    }
    h.get("kid")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or(JwtError::Malformed("manca kid"))
}

/// Verifica firma e attestazioni con la chiave del `kid` (già risolta dal chiamante).
pub fn verify(token: &str, key: &VerifyingKey, exp: &Expect, now: i64) -> Result<Claims, JwtError> {
    header_kid(token)?;
    let mut it = token.split('.');
    let (Some(h), Some(p), Some(s), None) = (it.next(), it.next(), it.next(), it.next()) else {
        return Err(JwtError::Malformed("servono tre parti"));
    };
    let sig = Signature::from_slice(&part(s, "firma")?).map_err(|_| JwtError::Signature)?;
    key.verify(format!("{h}.{p}").as_bytes(), &sig)
        .map_err(|_| JwtError::Signature)?;

    let c = json(&part(p, "attestazioni")?, "attestazioni")?;
    if c.get("iss").and_then(Value::as_str) != Some(exp.issuer.as_str()) {
        return Err(JwtError::Issuer);
    }
    let aud_ok = match c.get("aud") {
        Some(Value::String(a)) => *a == exp.audience,
        Some(Value::Array(v)) => v.iter().any(|a| a.as_str() == Some(exp.audience.as_str())),
        _ => false,
    };
    if !aud_ok {
        return Err(JwtError::Audience);
    }
    let num = |k: &str| c.get(k).and_then(Value::as_i64);
    match num("exp") {
        Some(e) if e + LEEWAY_S > now => {}
        Some(_) => return Err(JwtError::Expired),
        None => return Err(JwtError::Malformed("manca exp")),
    }
    if num("nbf").is_some_and(|n| n - LEEWAY_S > now) {
        return Err(JwtError::NotYetValid);
    }
    let sub = c
        .get("sub")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or(JwtError::Malformed("manca sub"))?;
    Ok(Claims {
        sub: sub.to_owned(),
        iat: num("iat"),
        auth_at: fresh_auth_at(c.get("amr")),
        aal: c.get("aal").and_then(Value::as_str).map(str::to_owned),
    })
}

/// `amr` di GoTrue/Hestia: `[{"method": "password", "timestamp": 1700000000}, …]`.
fn fresh_auth_at(amr: Option<&Value>) -> Option<i64> {
    amr?.as_array()?
        .iter()
        .filter(|m| {
            m.get("method")
                .and_then(Value::as_str)
                .is_some_and(|x| FRESH_METHODS.contains(&x))
        })
        .filter_map(|m| m.get("timestamp").and_then(Value::as_i64))
        .max()
}
