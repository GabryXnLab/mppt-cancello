//! Regole (ARCHITETTURA §8): modello JSON validato e parte pura `decide`. Nessun I/O: le azioni le esegue `act`.
//!
//! Trigger «di livello» (soglia, bit, assenza di dati): la regola si arma quando la condizione vale, scatta dopo la
//! permanenza `for_s` e resta attiva fino al rientro; con l'isteresi (`reset`) l'attesa e lo stato attivo finiscono
//! solo oltre il valore di rientro, così un'oscillazione attorno alla soglia non produce raffiche. Trigger «a
//! impulso» (fase, cron, evento): scattano nel giro in cui accade il fatto, senza rientro. Unica eccezione: un
//! trigger `link.disconnected` con l'episodio della sua notifica ancora aperto rientra al `link.connected` successivo.

use ampinvt::decode::Realtime;
use ampinvt::registry;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use serde::{Deserialize, Serialize};

use super::schedule::Cron;
use crate::derive::{self, Phase};
use crate::link::state::LinkEvent;
use crate::notify::Priority;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Series {
    BattV,
    PvV,
    ChargeA,
    TempBattC,
}

impl Series {
    pub fn read(self, rt: &Realtime) -> f64 {
        match self {
            Self::BattV => f64::from(rt.batt_cv) / 100.0,
            Self::PvV => f64::from(rt.pv_dv) / 10.0,
            Self::ChargeA => f64::from(rt.charge_ca) / 100.0,
            Self::TempBattC => f64::from(rt.temp_batt_dc) / 10.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub enum Op {
    #[serde(rename = "<")]
    Lt,
    #[serde(rename = "<=")]
    Le,
    #[serde(rename = ">")]
    Gt,
    #[serde(rename = ">=")]
    Ge,
}

impl Op {
    pub fn holds(self, x: f64, v: f64) -> bool {
        match self {
            Self::Lt => x < v,
            Self::Le => x <= v,
            Self::Gt => x > v,
            Self::Ge => x >= v,
        }
    }

    fn below(self) -> bool {
        matches!(self, Self::Lt | Self::Le)
    }
}

/// Byte di stato di `B3`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StatusByte {
    Alarms,
    Charge,
    Outputs,
}

fn bit_of(rt: &Realtime, byte: StatusByte, bit: u8) -> bool {
    let b = match byte {
        StatusByte::Alarms => rt.alarms.0,
        StatusByte::Charge => rt.charge.0,
        StatusByte::Outputs => rt.outputs.0,
    };
    b & (1 << bit) != 0
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Trigger {
    /// `series op value` per `for_s`; rientro oltre `reset` (default: appena la condizione non vale più).
    Threshold {
        series: Series,
        op: Op,
        value: f64,
        #[serde(default)]
        reset: Option<f64>,
        #[serde(default)]
        for_s: i64,
    },
    /// Bit `bit` (0-7) del byte di stato uguale a `set` per `for_s`.
    Bit {
        byte: StatusByte,
        bit: u8,
        #[serde(default = "yes")]
        set: bool,
        #[serde(default)]
        for_s: i64,
    },
    /// Cambio di fase, eventualmente solo da `from` e/o verso `to`.
    Phase {
        #[serde(default)]
        from: Option<Phase>,
        #[serde(default)]
        to: Option<Phase>,
    },
    /// Nessun campione da `for_s` secondi.
    NoData { for_s: i64 },
    /// Cron a cinque campi nel fuso del servizio.
    Cron { cron: String },
    /// Evento per nome (`link.disconnected`, `settings.external`, `action.failed`) o prefisso (`link.*`).
    Event { name: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Condition {
    Series {
        series: Series,
        op: Op,
        value: f64,
    },
    Phase {
        phases: Vec<Phase>,
    },
    Bit {
        byte: StatusByte,
        bit: u8,
        #[serde(default = "yes")]
        set: bool,
    },
    /// Ora locale in `[from, to)`; con `from > to` attraversa la mezzanotte.
    Hours {
        from: u8,
        to: u8,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuleAction {
    Notify {
        #[serde(default)]
        priority: Priority,
        title: String,
        #[serde(default)]
        body: String,
    },
    Command {
        key: String,
        #[serde(default)]
        duration_s: Option<i64>,
    },
    Write {
        key: String,
        value: i64,
    },
    /// Avvia la macro `name` (id) con i permessi della regola; l'esistenza si controlla all'esecuzione.
    Macro {
        name: String,
    },
    /// Mette in pausa le automazioni (comandi e scritture) per `duration_s`.
    Pause {
        duration_s: i64,
    },
}

/// Permessi per regola: senza nulla è `notify_only`. Li dà solo un admin (be-52).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(default, deny_unknown_fields)]
pub struct Permissions {
    pub may_command: bool,
    pub may_write: bool,
    pub may_touch_load: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    pub actions: Vec<RuleAction>,
    #[serde(default)]
    pub cooldown_s: i64,
    #[serde(default)]
    pub permissions: Permissions,
}

impl Condition {
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Series { value, .. } if !value.is_finite() => {
                Err("condizione: valore non finito".into())
            }
            Self::Bit { bit, .. } if *bit > 7 => Err("condizione: bit 0-7".into()),
            Self::Hours { from, to } if *from > 23 || *to > 24 => {
                Err("condizione: ore 0-23 e 0-24".into())
            }
            _ => Ok(()),
        }
    }

    /// Vale sulla lettura `rt` (una condizione che la chiede e non c'è è falsa) all'istante `now` nel fuso `tz`.
    pub fn holds(&self, rt: Option<&Realtime>, now: i64, tz: &TimeZone) -> bool {
        match self {
            Self::Series { series, op, value } => {
                rt.is_some_and(|rt| op.holds(series.read(rt), *value))
            }
            Self::Phase { phases } => rt.is_some_and(|rt| phases.contains(&derive::phase(rt))),
            Self::Bit { byte, bit, set } => rt.is_some_and(|rt| bit_of(rt, *byte, *bit) == *set),
            Self::Hours { from, to } => {
                let Ok(t) = Timestamp::from_second(now) else {
                    return false;
                };
                let h = tz.to_datetime(t).hour() as u8;
                if from <= to {
                    (*from..*to).contains(&h)
                } else {
                    h >= *from || h < *to
                }
            }
        }
    }
}

/// Tetto di `pause`: oltre, `now + duration_s` può traboccare (la pausa senza scadenza è dell'API).
const MAX_PAUSE_S: i64 = 365 * 86_400;
/// Buco senza letture oltre il quale l'attesa `for_s` riparte; uno più breve (collegamento che salta) no.
const MAX_BLIND_S: i64 = 120;

const EVENT_PREFIXES: [&str; 3] = ["link.", "settings.external", "action."];

impl Rule {
    /// JSON → regola validata.
    pub fn parse(json: &str) -> Result<Self, String> {
        let r: Self = serde_json::from_str(json).map_err(|e| format!("JSON: {e}"))?;
        r.validate()?;
        Ok(r)
    }

    pub fn validate(&self) -> Result<(), String> {
        let id_ok = !self.id.is_empty()
            && self.id.len() <= 64
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
        if !id_ok {
            return Err("id: 1-64 caratteri fra a-z, 0-9, `_`, `-`".into());
        }
        if self.cooldown_s < 0 {
            return Err("cooldown_s negativo".into());
        }
        match &self.trigger {
            Trigger::Threshold {
                op,
                value,
                reset,
                for_s,
                ..
            } => {
                if !value.is_finite() || reset.is_some_and(|r| !r.is_finite()) {
                    return Err("soglia: valori non finiti".into());
                }
                if let Some(r) = reset {
                    if (op.below() && r < value) || (!op.below() && r > value) {
                        return Err(format!(
                            "soglia: il rientro {r} deve stare dalla parte opposta della soglia {value}"
                        ));
                    }
                }
                if *for_s < 0 {
                    return Err("for_s negativo".into());
                }
            }
            Trigger::Bit { bit, for_s, .. } => {
                if *bit > 7 || *for_s < 0 {
                    return Err("bit: 0-7 e for_s ≥ 0".into());
                }
            }
            Trigger::Phase { .. } => {}
            Trigger::NoData { for_s } => {
                if *for_s <= 0 {
                    return Err("no_data: for_s > 0".into());
                }
            }
            Trigger::Cron { cron } => {
                Cron::parse(cron).map_err(|e| format!("cron `{cron}`: {e}"))?;
            }
            Trigger::Event { name } => {
                if !EVENT_PREFIXES.iter().any(|p| name.starts_with(p)) {
                    return Err(format!(
                        "evento `{name}`: atteso `link.*`, `settings.external` o `action.*`"
                    ));
                }
            }
        }
        for c in &self.conditions {
            c.validate()?;
        }
        if self.actions.is_empty() {
            return Err("nessuna azione".into());
        }
        for a in &self.actions {
            match a {
                RuleAction::Macro { name } if !super::macros::valid_id(name) => {
                    return Err(format!("macro `{name}`: id non valido"))
                }
                RuleAction::Command { key, .. } if registry::command(key).is_none() => {
                    return Err(format!("comando `{key}` sconosciuto"))
                }
                RuleAction::Write { key, .. } if registry::lookup(key).is_none() => {
                    return Err(format!("parametro `{key}` sconosciuto"))
                }
                RuleAction::Pause { duration_s } if !(1..=MAX_PAUSE_S).contains(duration_s) => {
                    return Err(format!("pause: duration_s 1..={MAX_PAUSE_S}"))
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Chiave di deduplica delle notifiche della regola.
    pub fn notice_key(&self) -> String {
        format!("rule:{}", self.id)
    }
}

/// Cosa la regola vede a questo giro.
#[derive(Debug, Clone, Default)]
pub struct Obs {
    /// Ultima lettura `B3` valida; `None` se vecchia o collegamento giù (i trigger di livello restano fermi).
    pub realtime: Option<Realtime>,
    /// Istante dell'ultimo campione; `None` se non ce n'è stato nessuno da quando il servizio è partito.
    pub sample_ts: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Nothing,
    Fire,
    Resolve,
    /// Avrebbe scattato, ma è nel cooldown.
    Held,
}

impl Decision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Nothing => "nothing",
            Self::Fire => "fire",
            Self::Resolve => "resolve",
            Self::Held => "held",
        }
    }
}

/// Storia della regola fra un giro e l'altro.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RuleState {
    /// Scattata e non ancora rientrata (solo trigger di livello).
    pub active: bool,
    /// Condizione vera (o nella banda d'isteresi) da quando.
    pub pending_since: Option<i64>,
    /// Trigger per cui è partita l'attesa: se la regola cambia, l'attesa riparte.
    pub pending_for: Option<Trigger>,
    /// Primo giro senza lettura valida dall'ultima lettura (trigger di livello).
    pub blind_since: Option<i64>,
    pub last_fired: Option<i64>,
    /// Già detto `Held` per questo episodio (un solo `Held` per episodio dei trigger di livello).
    pub held: bool,
    /// Minuto unix dell'ultimo scatto del cron (al più uno per minuto).
    pub last_cron_min: Option<i64>,
    pub last_phase: Option<Phase>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Level {
    On,
    /// Fra soglia e rientro: non arma, ma non disarma.
    Band,
    Off,
}

/// Una regola, un giro. `events`: nomi degli eventi arrivati dall'ultimo giro. `open`: la notifica della regola ha un
/// episodio aperto in archivio (conta solo per il rientro di `link.disconnected`).
pub fn decide(
    rule: &Rule,
    obs: &Obs,
    st: &RuleState,
    now: i64,
    tz: &TimeZone,
    events: &[String],
    open: bool,
) -> (Decision, RuleState) {
    let mut s = st.clone();
    let rt = obs.realtime.as_ref();
    let d = match &rule.trigger {
        Trigger::Threshold {
            series,
            op,
            value,
            reset,
            for_s,
        } => {
            let lvl = rt.map(|rt| {
                let x = series.read(rt);
                if op.holds(x, *value) {
                    Level::On
                } else {
                    match reset {
                        None => Level::Off,
                        Some(r) if (op.below() && x > *r) || (!op.below() && x < *r) => Level::Off,
                        Some(_) => Level::Band,
                    }
                }
            });
            level(rule, lvl, *for_s, obs, &mut s, now, tz)
        }
        Trigger::Bit {
            byte,
            bit,
            set,
            for_s,
        } => {
            let lvl = rt.map(|rt| {
                if bit_of(rt, *byte, *bit) == *set {
                    Level::On
                } else {
                    Level::Off
                }
            });
            level(rule, lvl, *for_s, obs, &mut s, now, tz)
        }
        Trigger::NoData { for_s } => {
            // Senza alcun campione la permanenza parte dal primo giro.
            let (on, wait) = match obs.sample_ts {
                Some(t) => (now - t >= *for_s, 0),
                None => (true, *for_s),
            };
            let lvl = Some(if on { Level::On } else { Level::Off });
            level(rule, lvl, wait, obs, &mut s, now, tz)
        }
        Trigger::Phase { from, to } => {
            let cur = rt.map(derive::phase);
            let prev = s.last_phase;
            if cur.is_some() {
                s.last_phase = cur;
            }
            match (prev, cur) {
                (Some(p), Some(c))
                    if p != c && from.is_none_or(|f| f == p) && to.is_none_or(|t| t == c) =>
                {
                    pulse(rule, obs, &mut s, now, tz)
                }
                _ => Decision::Nothing,
            }
        }
        Trigger::Cron { cron } => {
            let minute = now.div_euclid(60);
            let due = s.last_cron_min != Some(minute)
                && Cron::parse(cron).is_ok_and(|c| c.matches(now, tz));
            if due {
                s.last_cron_min = Some(minute);
                pulse(rule, obs, &mut s, now, tz)
            } else {
                Decision::Nothing
            }
        }
        Trigger::Event { name } => {
            if events.iter().any(|e| event_matches(name, e)) {
                pulse(rule, obs, &mut s, now, tz)
            } else if open && reconnected(name, events) {
                Decision::Resolve
            } else {
                Decision::Nothing
            }
        }
    };
    (d, s)
}

/// Il collegamento perso (trigger esatto, non un prefisso come `link.*`) è tornato in questo giro.
fn reconnected(pattern: &str, events: &[String]) -> bool {
    pattern == LinkEvent::Disconnected.name()
        && events.iter().any(|e| e == LinkEvent::Connected.name())
}

fn event_matches(pattern: &str, name: &str) -> bool {
    match pattern.strip_suffix('*') {
        Some(prefix) => name.starts_with(prefix),
        None => pattern == name,
    }
}

fn level(
    rule: &Rule,
    lvl: Option<Level>,
    for_s: i64,
    obs: &Obs,
    s: &mut RuleState,
    now: i64,
    tz: &TimeZone,
) -> Decision {
    let Some(lvl) = lvl else {
        s.blind_since.get_or_insert(now);
        return Decision::Nothing;
    };
    // La permanenza vale solo se osservata: non passa un buco lungo né una modifica del trigger.
    let blind = s.blind_since.take().is_some_and(|t| now - t > MAX_BLIND_S);
    if blind || s.pending_for.as_ref().is_some_and(|t| *t != rule.trigger) {
        s.pending_since = None;
        s.pending_for = None;
    }
    if s.active {
        if lvl == Level::Off {
            s.active = false;
            s.pending_since = None;
            return Decision::Resolve;
        }
        return Decision::Nothing;
    }
    match lvl {
        Level::Off => {
            s.pending_since = None;
            s.held = false;
            Decision::Nothing
        }
        Level::Band => Decision::Nothing,
        Level::On => {
            let since = *s.pending_since.get_or_insert(now);
            s.pending_for.get_or_insert_with(|| rule.trigger.clone());
            if now - since < for_s || !conditions_hold(rule, obs, now, tz) {
                return Decision::Nothing;
            }
            if cooling(rule, s, now) {
                if s.held {
                    return Decision::Nothing;
                }
                s.held = true;
                return Decision::Held;
            }
            s.active = true;
            s.held = false;
            s.pending_since = None;
            s.last_fired = Some(now);
            Decision::Fire
        }
    }
}

fn pulse(rule: &Rule, obs: &Obs, s: &mut RuleState, now: i64, tz: &TimeZone) -> Decision {
    if !conditions_hold(rule, obs, now, tz) {
        return Decision::Nothing;
    }
    if cooling(rule, s, now) {
        return Decision::Held;
    }
    s.last_fired = Some(now);
    Decision::Fire
}

fn cooling(rule: &Rule, s: &RuleState, now: i64) -> bool {
    s.last_fired.is_some_and(|t| now - t < rule.cooldown_s)
}

/// Tutte le condizioni (una che chiede una lettura che manca è falsa).
pub fn conditions_hold(rule: &Rule, obs: &Obs, now: i64, tz: &TimeZone) -> bool {
    let rt = obs.realtime.as_ref();
    rule.conditions.iter().all(|c| c.holds(rt, now, tz))
}

#[cfg(test)]
mod tests;
