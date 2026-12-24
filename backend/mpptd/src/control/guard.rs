//! Guardie (ARCHITETTURA §6 punto 2): ruolo e accesso per classe, interblocchi di sito, durate delle azioni a tempo,
//! bilanci di scrittura, intervallo fra commutazioni del carico, collegamento e `B2` freschi, automazioni in pausa.
//! I limiti e i vincoli incrociati del registro li applica già `plan` (validazione dei valori).

use std::collections::HashMap;

use ampinvt::decode::Settings;
use ampinvt::frame::{Action, Request};

use super::plan::{Plan, Step};
use super::Refusal;
use crate::auth::Principal;

/// Che cosa alimenta router ed Elfin del sito (Q1): finché non si sa, `Unknown` vale come `Load`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, utoipa::ToSchema,
)]
#[serde(rename_all = "lowercase")]
pub enum LinkPower {
    Unknown,
    Battery,
    Load,
}

/// Configurazione del sito: parametri del modulo e, sopra, le modifiche dall'app con un piano `site` (`site.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Site {
    pub link_power: LinkPower,
    /// `false` finché be-74 non è passata sul posto.
    pub allow_load_control: bool,
    pub max_block_charge_s: i64,
    pub max_load_off_s: i64,
}

impl Default for Site {
    fn default() -> Self {
        Self {
            link_power: LinkPower::Unknown,
            allow_load_control: false,
            max_block_charge_s: 30 * 60,
            max_load_off_s: 6 * 3600,
        }
    }
}

pub const WRITES_PER_PARAM_DAY: u32 = 20;
pub const WRITES_TOTAL_DAY: u32 = 100;
pub const RULE_ACTIONS_DAY: u32 = 3;
pub const LOAD_SWITCH_GAP_S: i64 = 60;
pub const SETTINGS_MAX_AGE_S: i64 = 15 * 60;

/// Chi applica il piano.
pub enum Origin<'a> {
    /// Utente o token dall'API.
    Api(&'a Principal),
    /// Regola, macro o script: i permessi per oggetto li controlla be-51 prima di arrivare qui.
    Automation,
}

/// Stato del servizio che le guardie leggono (contatori del giorno dal registro delle azioni).
#[derive(Debug, Clone, Default)]
pub struct State {
    pub link_online: bool,
    /// Falso dopo un evento `link.identity` finché un admin non conferma (`POST /link/identity/confirm`).
    pub identity_ok: bool,
    pub settings_age_s: Option<i64>,
    /// Scritture `D0` applicate oggi per codice, e in tutto.
    pub writes_today: HashMap<u8, u32>,
    pub writes_total_today: u32,
    /// Azioni delle automazioni oggi.
    pub automation_today: u32,
    pub last_load_switch: Option<i64>,
    pub automation_paused: bool,
}

/// Il passo può togliere corrente al carico (e forse al collegamento, Q1)?
pub fn touches_load(step: &Step, s: &Settings) -> bool {
    match step.request {
        Request::Command(Action::LoadOff) => true,
        Request::Write(w) => match w.code() {
            0x0C => true,
            // Alzare lo stacco può spegnere il carico subito.
            0x23 => step.after.is_some_and(|a| a > i64::from(s.cutoff_cv)),
            _ => false,
        },
        // La console di frame non aggira l'interblocco: per un `D0 23` grezzo non si guarda il verso.
        Request::Raw(_) => matches!(
            (step.frame[1], step.frame[2]),
            (0xC0, 4) | (0xD0 | 0xDB, 0x0C | 0x23)
        ),
        _ => false,
    }
}

fn switches_load(step: &Step) -> bool {
    match step.request {
        Request::Command(a) => matches!(a, Action::LoadOff | Action::LoadOnAfterOff),
        Request::Raw(_) => matches!((step.frame[1], step.frame[2]), (0xC0, 3 | 4)),
        _ => false,
    }
}

/// Guardia di un piano `site` (be-81): solo ruolo e accesso della classe; non tocca il bus, quindi niente collegamento,
/// `B2` né bilanci. L'interblocco dei valori lo controlla `site::SiteSettings::propose`.
pub fn check_site(
    plan: &Plan,
    origin: &Origin,
    now: i64,
    require_aal2: bool,
) -> Result<(), Refusal> {
    who(origin, plan, now, require_aal2)
}

fn who(origin: &Origin, plan: &Plan, now: i64, require_aal2: bool) -> Result<(), Refusal> {
    let forbidden = |e: crate::auth::AuthError| match e {
        crate::auth::AuthError::Forbidden(code, d) => Refusal::new(code, d),
        crate::auth::AuthError::Unauthenticated(d) | crate::auth::AuthError::Internal(d) => {
            Refusal::new("role", d)
        }
    };
    match origin {
        Origin::Api(p) if plan.requires.recent => p
            .require_recent(plan.requires.role, now, plan.requires.aal2 && require_aal2)
            .map_err(forbidden),
        Origin::Api(p) => p.require(plan.requires.role).map_err(forbidden),
        Origin::Automation => Ok(()),
    }
}

/// Tutte le guardie, in ordine; la prima che non passa dà il motivo.
pub fn check(
    plan: &Plan,
    origin: &Origin,
    st: &State,
    site: &Site,
    settings: &Settings,
    now: i64,
    require_aal2: bool,
) -> Result<(), Refusal> {
    who(origin, plan, now, require_aal2)?;
    if matches!(origin, Origin::Automation) {
        if st.automation_paused {
            return Err(Refusal::new("paused", "automazioni in pausa"));
        }
        if st.automation_today >= RULE_ACTIONS_DAY {
            return Err(Refusal::new(
                "budget",
                format!("le automazioni hanno già agito {RULE_ACTIONS_DAY} volte oggi"),
            ));
        }
    }
    if !st.link_online {
        return Err(Refusal::new("link", "collegamento con l'Elfin non online"));
    }
    if !st.identity_ok {
        return Err(Refusal::new(
            "identity",
            "il dispositivo non torna con l'ultima istantanea (link.identity): un admin deve confermarlo",
        ));
    }
    if !st.settings_age_s.is_some_and(|a| a <= SETTINGS_MAX_AGE_S) {
        return Err(Refusal::new(
            "stale_settings",
            "impostazioni (B2) più vecchie di 15 min: rileggile prima",
        ));
    }

    let mut per_code: HashMap<u8, u32> = HashMap::new();
    let mut total = 0;
    for s in &plan.steps {
        if touches_load(s, settings) {
            if site.link_power != LinkPower::Battery {
                return Err(Refusal::new(
                    "interlock",
                    format!(
                        "{}: router ed Elfin potrebbero stare sotto l'uscita LOAD (link_power = {:?}): spegnerla chiude il collegamento e nessuno la riaccende da remoto",
                        s.key, site.link_power
                    ),
                ));
            }
            if !site.allow_load_control {
                return Err(Refusal::new(
                    "interlock",
                    format!(
                        "{}: controllo del carico non abilitato sul server (allow_load_control)",
                        s.key
                    ),
                ));
            }
        }
        if let Some(d) = s.duration_s {
            let max = match s.request {
                Request::Command(Action::LoadOff) => site.max_load_off_s,
                _ => site.max_block_charge_s,
            };
            if d <= 0 || d > max {
                return Err(Refusal::new(
                    "duration",
                    format!("{}: durata {d} s fuori da 1..={max}", s.key),
                ));
            }
        }
        budgets(s, st, now, &mut per_code, &mut total)?;
    }
    Ok(())
}

/// Ciò che gli altri piani consumano: intervallo del carico e scritture del giorno. `per_code` e `total` contano le
/// scritture dei passi già visti dello stesso piano. Le macro lo richiamano a ogni passo.
pub fn budgets(
    s: &Step,
    st: &State,
    now: i64,
    per_code: &mut HashMap<u8, u32>,
    total: &mut u32,
) -> Result<(), Refusal> {
    if switches_load(s)
        && st
            .last_load_switch
            .is_some_and(|t| now - t < LOAD_SWITCH_GAP_S)
    {
        return Err(Refusal::new(
            "load_gap",
            format!(
                "{}: meno di {LOAD_SWITCH_GAP_S} s dall'ultima commutazione del carico",
                s.key
            ),
        ));
    }
    if let Request::Write(w) = s.request {
        let n = per_code.entry(w.code()).or_default();
        *n += 1;
        *total += 1;
        if st.writes_today.get(&w.code()).copied().unwrap_or(0) + *n > WRITES_PER_PARAM_DAY {
            return Err(Refusal::new(
                "budget",
                format!("{}: già {WRITES_PER_PARAM_DAY} scritture oggi", s.key),
            ));
        }
        if st.writes_total_today + *total > WRITES_TOTAL_DAY {
            return Err(Refusal::new(
                "budget",
                format!("già {WRITES_TOTAL_DAY} scritture oggi in tutto"),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
