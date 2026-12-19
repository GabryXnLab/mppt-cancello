//! Piano (ARCHITETTURA §6 punto 1): la richiesta diventa passi col frame esatto, prima → dopo, classe, avvisi e
//! requisiti. Scade in 60 s, è legato a chi l'ha chiesto e all'hash dell'ultima istantanea `B2`.

use ampinvt::decode::Settings;
use ampinvt::frame::{Action, Clock, Raw, Request};
use ampinvt::registry::{self, Class, Limits};
use sha2::{Digest, Sha256};

use super::Refusal;

/// Durata di validità di un piano.
pub const PLAN_TTL_S: i64 = 60;

/// Una richiesta elementare (profili e macro arrivano come più `Ask`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// Comando `C0` del registro; `duration_s` obbligatoria per quelli solo a tempo.
    Command {
        key: String,
        duration_s: Option<i64>,
    },
    /// Scrittura `D0` di un parametro del registro, nella scala del frame.
    Write { key: String, value: i64 },
    /// `DF`: anno a due cifre, mese, giorno, ora, minuto (ora locale del regolatore).
    Clock {
        year: u8,
        month: u8,
        day: u8,
        hour: u8,
        minute: u8,
    },
    /// Console di frame: 8 byte con checksum.
    Raw { bytes: Vec<u8> },
}

/// Cosa rileggere dopo il passo (§6 punto 4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verify {
    /// Dopo un `D0`: `B2`, col valore atteso.
    Settings { code: u8, expect: i64 },
    /// Dopo un `C0`: `B3`.
    Realtime { action: Action },
    /// `DF` e frame grezzi: niente da rileggere.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    /// Chiave del registro (`charge_voltage`, `load_off`), `clock` o `raw`.
    pub key: String,
    pub request: Request,
    pub frame: [u8; 8],
    pub class: Class,
    pub before: Option<i64>,
    pub after: Option<i64>,
    /// Per le azioni a tempo (`C0 02`, `C0 04`): dopo quanto parte il comando opposto.
    pub duration_s: Option<i64>,
    pub verify: Verify,
}

/// Ciò che serve per applicare il piano (lo controllano `guard` e l'API).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Requires {
    pub role: crate::auth::Role,
    /// `caution`: conferma semplice; da `danger`: frase di conferma.
    pub confirm: bool,
    pub phrase: bool,
    /// Accesso recente (`amr` ≤ 5 min, non `iat`); `aal2` per le `critical` se configurato.
    pub recent: bool,
    pub aal2: bool,
}

impl Requires {
    pub fn for_class(c: Class) -> Self {
        use crate::auth::Role;
        match c {
            Class::Safe => Self {
                role: Role::Operator,
                confirm: false,
                phrase: false,
                recent: false,
                aal2: false,
            },
            Class::Caution => Self {
                role: Role::Operator,
                confirm: true,
                phrase: false,
                recent: false,
                aal2: false,
            },
            Class::Danger => Self {
                role: Role::Admin,
                confirm: true,
                phrase: true,
                recent: true,
                aal2: false,
            },
            Class::Critical => Self {
                role: Role::Admin,
                confirm: true,
                phrase: true,
                recent: true,
                aal2: true,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub id: String,
    pub actor: String,
    pub created: i64,
    pub expires: i64,
    pub settings_hash: String,
    pub steps: Vec<Step>,
    /// La classe più alta dei passi.
    pub class: Class,
    pub requires: Requires,
    /// La frase da ridigitare (da `danger`): contiene l'id, così non vale per un altro piano.
    pub phrase: Option<String>,
    pub warnings: Vec<String>,
    /// Piano di una macro: come i `steps` si intrecciano ad attese, verifiche e avvisi.
    pub flow: Option<super::flow::MacroFlow>,
}

/// Contesto del piano: impostazioni lette e limiti della batteria in configurazione.
pub struct Ctx<'a> {
    pub settings: &'a Settings,
    pub limits: &'a Limits,
    pub actor: &'a str,
    pub now: i64,
}

pub fn settings_hash(s: &Settings) -> String {
    Sha256::digest(format!("{s:?}").as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn rank(c: Class) -> u8 {
    match c {
        Class::Safe => 0,
        Class::Caution => 1,
        Class::Danger => 2,
        Class::Critical => 3,
    }
}

fn step(ask: &Ask, ctx: &Ctx, warnings: &mut Vec<String>) -> Result<Step, Refusal> {
    let mk = |key: &str, request: Request, class, before, after, duration_s, verify| Step {
        key: key.to_owned(),
        frame: request.encode(),
        request,
        class,
        before,
        after,
        duration_s,
        verify,
    };
    Ok(match ask {
        Ask::Command { key, duration_s } => {
            let c = registry::command(key)
                .ok_or_else(|| Refusal::new("unknown", format!("comando `{key}` sconosciuto")))?;
            let action = Action::from_code(c.action).expect("registro coerente col codec");
            if c.timed_only && duration_s.is_none() {
                return Err(Refusal::new(
                    "timed_only",
                    format!("`{key}` esiste solo con una durata"),
                ));
            }
            if !c.timed_only && duration_s.is_some() {
                return Err(Refusal::new(
                    "not_timed",
                    format!("`{key}` non accetta una durata"),
                ));
            }
            if !c.note.is_empty() {
                warnings.push(format!("{key}: {}", c.note));
            }
            mk(
                key,
                Request::Command(action),
                c.class,
                None,
                None,
                *duration_s,
                Verify::Realtime { action },
            )
        }
        Ask::Write { key, value } => {
            let p = registry::lookup(key)
                .ok_or_else(|| Refusal::new("unknown", format!("parametro `{key}` sconosciuto")))?;
            let w = p
                .validate(*value, ctx.settings, ctx.limits)
                .map_err(|e| Refusal::new("limits", format!("{key}: {e}")))?;
            let before = registry::current_value(key, ctx.settings);
            if before == Some(*value) {
                warnings.push(format!(
                    "{key}: è già {value}, la scrittura non cambia nulla"
                ));
            }
            if p.relevant_if.is_some_and(|r| !r.applies(ctx.settings)) {
                warnings.push(format!("{key}: non ha effetto con le impostazioni attuali"));
            }
            if !p.note.is_empty() {
                warnings.push(format!("{key}: {}", p.note));
            }
            mk(
                key,
                Request::Write(w),
                p.class,
                before,
                Some(*value),
                None,
                Verify::Settings {
                    code: p.code,
                    expect: *value,
                },
            )
        }
        Ask::Clock {
            year,
            month,
            day,
            hour,
            minute,
        } => {
            let c = Clock::new(*year, *month, *day, *hour, *minute)
                .map_err(|e| Refusal::new("limits", e.to_string()))?;
            warnings.push("clock: l'orologio non si rilegge, l'esito resta dall'eco".into());
            mk(
                "clock",
                Request::SetClock(c),
                Class::Caution,
                None,
                None,
                None,
                Verify::None,
            )
        }
        Ask::Raw { bytes } => {
            let r = Raw::new(bytes).map_err(|e| Refusal::new("forbidden", e.to_string()))?;
            // `C0 02`/`C0 04` esistono solo a tempo (§6.1): grezzi resterebbero attivi senza ritorno.
            if let Some(c) = registry::COMMANDS
                .iter()
                .find(|c| bytes[1] == 0xC0 && c.action == bytes[2] && c.timed_only)
            {
                return Err(Refusal::new(
                    "timed_only",
                    format!(
                        "raw: `{}` esiste solo a tempo, usa il comando con una durata",
                        c.key
                    ),
                ));
            }
            warnings.push(
                "raw: frame fuori dal registro, nessuna verifica né guardia sui valori".into(),
            );
            mk(
                "raw",
                Request::Raw(r),
                Class::Critical,
                None,
                None,
                None,
                Verify::None,
            )
        }
    })
}

/// Id casuale di un piano (24 cifre esadecimali).
pub fn new_id() -> String {
    let mut b = [0u8; 12];
    getrandom::fill(&mut b).expect("generatore casuale del sistema");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Richieste → piano. Non tocca il bus né l'archivio; un passo non valido rifiuta tutto il piano.
pub fn plan(asks: &[Ask], ctx: &Ctx) -> Result<Plan, Refusal> {
    if asks.is_empty() {
        return Err(Refusal::new("empty", "il piano non ha passi"));
    }
    let mut warnings = Vec::new();
    // Ogni scrittura è controllata sulle impostazioni che avrà dopo i passi precedenti (un profilo alza la
    // sovratensione prima della carica); il bus vede i passi nello stesso ordine.
    let mut after = *ctx.settings;
    let mut steps = Vec::with_capacity(asks.len());
    for a in asks {
        let c = Ctx {
            settings: &after,
            limits: ctx.limits,
            actor: ctx.actor,
            now: ctx.now,
        };
        steps.push(step(a, &c, &mut warnings)?);
        if let Ask::Write { key, value } = a {
            after = registry::with_value(key, *value, &after);
        }
    }
    let class = steps
        .iter()
        .map(|s| s.class)
        .max_by_key(|c| rank(*c))
        .expect("almeno un passo");
    let id = new_id();
    let requires = Requires::for_class(class);
    Ok(Plan {
        phrase: requires.phrase.then(|| format!("applica {}", &id[..6])),
        id,
        actor: ctx.actor.to_owned(),
        created: ctx.now,
        expires: ctx.now + PLAN_TTL_S,
        settings_hash: settings_hash(ctx.settings),
        steps,
        class,
        requires,
        warnings,
        flow: None,
    })
}

impl Plan {
    /// Al momento di applicarlo: non scaduto, stesso utente, impostazioni non cambiate (altrimenti 409 e si ripianifica).
    pub fn still_valid(&self, actor: &str, settings: &Settings, now: i64) -> Result<(), Refusal> {
        if now >= self.expires {
            return Err(Refusal::new("expired", "piano scaduto: ripianifica"));
        }
        if actor != self.actor {
            return Err(Refusal::new("actor", "il piano è di un altro utente"));
        }
        if settings_hash(settings) != self.settings_hash {
            return Err(Refusal::new(
                "settings_changed",
                "impostazioni cambiate dopo il piano: ripianifica",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests;
