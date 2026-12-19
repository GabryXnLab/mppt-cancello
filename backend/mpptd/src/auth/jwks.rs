//! JWKS di Hestia: chiavi EC P-256 per `kid`, in cache. Un `kid` sconosciuto fa rileggere il JWKS (rotazione), ma
//! non più di una volta per `refetch_after`; dopo `MAX_AGE_S` si rilegge comunque (chiavi ritirate). Se la lettura
//! fallisce restano le chiavi vecchie: Hestia spento non chiude fuori chi ha già un token valido.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::ecdsa::VerifyingKey;
use p256::EncodedPoint;
use serde_json::Value;

/// Età oltre la quale il JWKS si rilegge anche per un `kid` noto.
pub const MAX_AGE_S: i64 = 3600;

/// Da dove arriva il JWKS (HTTP in servizio, finto nelle prove).
pub trait Source: Send + Sync {
    fn fetch(&self) -> Result<String, String>;
}

/// JWKS letto via HTTP(S) con un tempo massimo; bloccante: chiamarlo fuori dal runtime asincrono.
pub struct HttpSource {
    url: String,
    agent: ureq::Agent,
}

impl HttpSource {
    pub fn new(url: &str) -> Self {
        // Fornitore crittografico di rustls: una sola volta per processo, gli errori dicono «già installato».
        // ring (deprecato in 0.23.48 solo per lo scambio post-quantistico) evita aws-lc e la sua build in C nel
        // binario statico; qui serve a leggere una chiave pubblica.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(5)))
            .build()
            .new_agent();
        Self {
            url: url.to_owned(),
            agent,
        }
    }
}

impl Source for HttpSource {
    fn fetch(&self) -> Result<String, String> {
        self.agent
            .get(&self.url)
            .call()
            .and_then(|mut r| r.body_mut().read_to_string())
            .map_err(|e| format!("JWKS {}: {e}", self.url))
    }
}

/// Chiavi ES256 del documento; le altre (RSA, altre curve, `use` diverso da `sig`) si ignorano.
pub fn parse(doc: &str) -> Result<HashMap<String, VerifyingKey>, String> {
    let v: Value = serde_json::from_str(doc).map_err(|e| format!("JWKS non è JSON: {e}"))?;
    let keys = v
        .get("keys")
        .and_then(Value::as_array)
        .ok_or("JWKS senza keys")?;
    let s = |k: &Value, f: &str| k.get(f).and_then(Value::as_str).map(str::to_owned);
    let mut out = HashMap::new();
    for k in keys {
        if s(k, "kty").as_deref() != Some("EC")
            || s(k, "crv").as_deref() != Some("P-256")
            || s(k, "use").is_some_and(|u| u != "sig")
            || s(k, "alg").is_some_and(|a| a != "ES256")
        {
            continue;
        }
        let (Some(kid), Some(x), Some(y)) = (s(k, "kid"), s(k, "x"), s(k, "y")) else {
            continue;
        };
        let coord = |c: &str| URL_SAFE_NO_PAD.decode(c).ok().filter(|b| b.len() == 32);
        let (Some(x), Some(y)) = (coord(&x), coord(&y)) else {
            continue;
        };
        let point =
            EncodedPoint::from_affine_coordinates(x.as_slice().into(), y.as_slice().into(), false);
        if let Ok(key) = VerifyingKey::from_encoded_point(&point) {
            out.insert(kid, key);
        }
    }
    Ok(out)
}

struct Cache {
    keys: HashMap<String, VerifyingKey>,
    /// Istante (s) dell'ultimo tentativo di lettura, riuscito o no, e dell'ultima lettura riuscita.
    tried: Option<i64>,
    fetched: Option<i64>,
}

pub struct Jwks {
    source: Box<dyn Source>,
    refetch_after: i64,
    cache: Mutex<Cache>,
}

impl Jwks {
    pub fn new(source: Box<dyn Source>, refetch_after_s: i64) -> Self {
        Self {
            source,
            refetch_after: refetch_after_s,
            cache: Mutex::new(Cache {
                keys: HashMap::new(),
                tried: None,
                fetched: None,
            }),
        }
    }

    /// La chiave del `kid`; se manca e il JWKS non è stato letto da poco, lo rilegge. Bloccante.
    pub fn key(&self, kid: &str, now: i64) -> Option<VerifyingKey> {
        let mut c = self.cache.lock().expect("cache JWKS avvelenata");
        let known = c.keys.get(kid).copied();
        let fresh = c.fetched.is_some_and(|f| now - f < MAX_AGE_S);
        if (fresh && known.is_some()) || c.tried.is_some_and(|t| now - t < self.refetch_after) {
            return known;
        }
        c.tried = Some(now);
        match self.source.fetch().and_then(|d| parse(&d)) {
            Ok(keys) => {
                c.keys = keys;
                c.fetched = Some(now);
            }
            Err(e) => eprintln!("mpptd auth: {e}"),
        }
        c.keys.get(kid).copied()
    }
}
