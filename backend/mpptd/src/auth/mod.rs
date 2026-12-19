//! Autenticazione e ruoli (ARCHITETTURA §5): `Authorization: Bearer` con un JWT di Hestia (ES256 col JWKS) o un token
//! macchina `mppt_…` (hash nell'archivio). Il ruolo viene da `members` per `sub` (mai per email); il `sub` della
//! configurazione è sempre admin. Un utente sconosciuto è autenticato ma senza ruolo: vede solo `/me`.

pub mod jwks;
pub mod jwt;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};

use crate::poll::SharedStore;
use jwks::Jwks;
use jwt::Expect;

/// Prefisso dei token macchina.
pub const TOKEN_PREFIX: &str = "mppt_";
/// Età massima dell'accesso (`amr[].timestamp`, mai `iat`, che un refresh rinnova) per le azioni che lo chiedono recente.
pub const RECENT_S: i64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Role {
    Viewer,
    Operator,
    Admin,
}

impl Role {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "viewer" => Some(Self::Viewer),
            "operator" => Some(Self::Operator),
            "admin" => Some(Self::Admin),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Operator => "operator",
            Self::Admin => "admin",
        }
    }

    /// Ruoli che un token macchina può avere: mai admin.
    pub fn allowed_for_token(self) -> bool {
        self != Self::Admin
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Identity {
    User {
        sub: String,
        /// `iat` del JWT: solo informativo (`/me`), si rinnova a ogni refresh.
        iat: Option<i64>,
        /// Ultimo accesso con password, TOTP o passkey (`amr`): è questo che decide l'accesso recente.
        auth_at: Option<i64>,
        aal: Option<String>,
    },
    Token {
        id: i64,
        name: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Principal {
    pub identity: Identity,
    pub role: Option<Role>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    /// 401: manca o non vale l'intestazione.
    Unauthenticated(String),
    /// 403: autenticato, ma non basta. Il codice (be-83) dice alla UI come reagire senza leggere il testo:
    /// `role` (ruolo insufficiente), `no_role`, `recent` (rifai il login), `aal2` (serve il TOTP), `user_only`.
    Forbidden(&'static str, String),
    /// 500: archivio.
    Internal(String),
}

impl Principal {
    /// Nome stabile per i registri: `sub` o `token:<id>`.
    pub fn actor(&self) -> String {
        match &self.identity {
            Identity::User { sub, .. } => sub.clone(),
            Identity::Token { id, .. } => format!("token:{id}"),
        }
    }

    pub fn require(&self, need: Role) -> Result<(), AuthError> {
        match self.role {
            Some(r) if r >= need => Ok(()),
            Some(r) => Err(AuthError::Forbidden(
                "role",
                format!("serve il ruolo {}, hai {}", need.as_str(), r.as_str()),
            )),
            None => Err(AuthError::Forbidden(
                "no_role",
                "nessun ruolo: chiedi a un admin di aggiungerti".into(),
            )),
        }
    }

    /// Per le azioni `danger`/`critical`: un utente (mai un token macchina) con accesso recente e, se `aal2`,
    /// con il secondo fattore.
    pub fn require_recent(&self, need: Role, now: i64, aal2: bool) -> Result<(), AuthError> {
        self.require(need)?;
        let Identity::User { auth_at, aal, .. } = &self.identity else {
            return Err(AuthError::Forbidden(
                "user_only",
                "azione riservata a un utente, non a un token".into(),
            ));
        };
        if !auth_at.is_some_and(|t| now - t <= RECENT_S && t <= now + jwt::LEEWAY_S) {
            return Err(AuthError::Forbidden(
                "recent",
                "accesso non recente: rifai il login".into(),
            ));
        }
        if aal2 && aal.as_deref() != Some("aal2") {
            return Err(AuthError::Forbidden(
                "aal2",
                "serve il secondo fattore (aal2)".into(),
            ));
        }
        Ok(())
    }
}

/// Token macchina nuovo: (testo da mostrare una volta, hash da salvare).
pub fn new_token() -> (String, String) {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("generatore casuale del sistema");
    let t = format!("{TOKEN_PREFIX}{}", URL_SAFE_NO_PAD.encode(b));
    let h = token_hash(&t);
    (t, h)
}

pub fn token_hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub struct Auth {
    /// Assente se la configurazione non dà emittente e JWKS: allora valgono solo i token macchina.
    jwt: Option<(Expect, Jwks)>,
    admin_sub: Option<String>,
    /// Le azioni `critical` chiedono `aal2` (decisione D4).
    pub require_aal2: bool,
    /// Solo con `--demo` (be-84): accetta `demo::DEMO_ADMIN_TOKEN` come utente admin con accesso recente e aal2.
    demo_admin: bool,
}

impl Auth {
    pub fn new(jwt: Option<(Expect, Jwks)>, admin_sub: Option<String>, require_aal2: bool) -> Self {
        Self {
            jwt,
            admin_sub: admin_sub.filter(|s| !s.is_empty()),
            require_aal2,
            demo_admin: false,
        }
    }

    /// Modalità demo: il token admin di dimostrazione vale (mai fuori da `--demo`, che non ha un regolatore vero).
    pub fn with_demo_admin(mut self) -> Self {
        self.demo_admin = true;
        self
    }

    /// Valore dell'intestazione `Authorization` → chi è. Bloccante (JWKS, archivio): fuori dal runtime asincrono.
    pub fn authenticate(
        &self,
        store: &SharedStore,
        header: Option<&str>,
        now: i64,
    ) -> Result<Principal, AuthError> {
        let bearer = header
            .and_then(|h| h.strip_prefix("Bearer "))
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| AuthError::Unauthenticated("manca Authorization: Bearer".into()))?;
        let lock = || {
            store
                .lock()
                .map_err(|_| AuthError::Internal("archivio avvelenato".into()))
        };

        if self.demo_admin && bearer == crate::demo::DEMO_ADMIN_TOKEN {
            return Ok(Principal {
                identity: Identity::User {
                    sub: crate::demo::DEMO_ADMIN_SUB.into(),
                    iat: Some(now),
                    auth_at: Some(now),
                    aal: Some("aal2".into()),
                },
                role: Some(Role::Admin),
            });
        }
        if bearer.starts_with(TOKEN_PREFIX) {
            let t = lock()?
                .token_by_hash(&token_hash(bearer), now)
                .map_err(|e| AuthError::Internal(e.to_string()))?
                .ok_or_else(|| AuthError::Unauthenticated("token sconosciuto o scaduto".into()))?;
            let role = Role::parse(&t.role).filter(|r| r.allowed_for_token());
            return Ok(Principal {
                identity: Identity::Token {
                    id: t.id,
                    name: t.name,
                },
                role,
            });
        }

        let Some((expect, keys)) = &self.jwt else {
            return Err(AuthError::Unauthenticated(
                "login Hestia non configurato: solo token macchina".into(),
            ));
        };
        let bad = |e: jwt::JwtError| AuthError::Unauthenticated(e.to_string());
        let kid = jwt::header_kid(bearer).map_err(bad)?;
        let key = keys
            .key(&kid, now)
            .ok_or_else(|| bad(jwt::JwtError::UnknownKid(kid)))?;
        let c = jwt::verify(bearer, &key, expect, now).map_err(bad)?;
        let role = if self.admin_sub.as_deref() == Some(c.sub.as_str()) {
            Some(Role::Admin)
        } else {
            lock()?
                .member_role(&c.sub)
                .map_err(|e| AuthError::Internal(e.to_string()))?
                .as_deref()
                .and_then(Role::parse)
        };
        Ok(Principal {
            identity: Identity::User {
                sub: c.sub,
                iat: c.iat,
                auth_at: c.auth_at,
                aal: c.aal,
            },
            role,
        })
    }

    pub fn is_config_admin(&self, sub: &str) -> bool {
        self.admin_sub.as_deref() == Some(sub)
    }
}

#[cfg(test)]
pub(crate) mod tests;
