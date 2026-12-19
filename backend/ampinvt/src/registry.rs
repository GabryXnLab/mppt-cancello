//! Registro dei parametri e dei comandi: una tabella sola, fonte di validazione, documentazione e UI
//! (ARCHITETTURA §6-§7). `0A` (tensione nominale) e `11` (codice modello) non hanno riga: sono vietati.
//! Valori sempre come interi nella scala del frame (`cV` centesimi di volt, `cA` centesimi di ampere,
//! fasce come `hhmm`, p.es. 1830).

use serde::Serialize;

use crate::decode::{Settings, Time};
use crate::frame::{Action, BuildError, Write, WriteData};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Class {
    Safe,
    Caution,
    Danger,
    Critical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Centesimi di volt.
    Cv,
    /// Centesimi di ampere.
    Ca,
    /// Intero con unità (V interi, secondi).
    Int,
    Enum,
    /// Maschera di bit: `values` elenca i bit.
    Flags,
    /// Ora e minuto come `hhmm` (4 byte, una cifra per byte).
    Hhmm,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Label {
    pub it: &'static str,
    pub en: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct EnumValue {
    pub value: u8,
    pub label: Label,
}

/// Quando il parametro ha effetto sul regolatore.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Relevance {
    /// Solo con la modalità uscita indicata.
    OutputMode(u8),
    /// Ignorato con litio o riconoscimento automatico della batteria.
    ManualNonLithium,
}

impl Relevance {
    pub fn applies(self, s: &Settings) -> bool {
        match self {
            Self::OutputMode(m) => s.output_mode == m,
            Self::ManualNonLithium => s.battery_type != 3 && s.recognition == 1,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Param {
    pub key: &'static str,
    /// Codice `D0`.
    pub code: u8,
    /// Offset in `B2`.
    pub offset: usize,
    /// Byte del dato: 1, 2 o 4.
    pub width: u8,
    pub kind: Kind,
    pub unit: &'static str,
    /// Limiti del protocollo (non del regolatore: per le tensioni sono quelli del codec).
    pub min: i64,
    pub max: i64,
    pub step: i64,
    pub values: &'static [EnumValue],
    pub class: Class,
    pub relevant_if: Option<Relevance>,
    pub label: Label,
    pub note: &'static str,
}

impl Param {
    const fn base(
        key: &'static str,
        code: u8,
        offset: usize,
        kind: Kind,
        class: Class,
        it: &'static str,
        en: &'static str,
    ) -> Self {
        Self {
            key,
            code,
            offset,
            width: 2,
            kind,
            unit: "",
            min: 0,
            max: 0,
            step: 1,
            values: &[],
            class,
            relevant_if: None,
            label: Label { it, en },
            note: "",
        }
    }
    const fn volt(
        key: &'static str,
        code: u8,
        offset: usize,
        class: Class,
        it: &'static str,
        en: &'static str,
    ) -> Self {
        let mut p = Self::base(key, code, offset, Kind::Cv, class, it, en);
        p.unit = "V";
        p.max = 6000;
        p
    }
    const fn amp(
        key: &'static str,
        code: u8,
        offset: usize,
        class: Class,
        it: &'static str,
        en: &'static str,
    ) -> Self {
        let mut p = Self::base(key, code, offset, Kind::Ca, class, it, en);
        p.unit = "A";
        p.min = 100;
        p.max = 10000;
        p
    }
    const fn int(
        key: &'static str,
        code: u8,
        offset: usize,
        unit: &'static str,
        it: &'static str,
        en: &'static str,
    ) -> Self {
        let mut p = Self::base(key, code, offset, Kind::Int, Class::Caution, it, en);
        p.unit = unit;
        p.max = 999;
        p
    }
    const fn enumeration(
        key: &'static str,
        code: u8,
        offset: usize,
        class: Class,
        it: &'static str,
        en: &'static str,
        values: &'static [EnumValue],
    ) -> Self {
        let mut p = Self::base(key, code, offset, Kind::Enum, class, it, en);
        p.width = 1;
        p.max = values[values.len() - 1].value as i64;
        p.values = values;
        p
    }
    const fn hhmm(
        key: &'static str,
        code: u8,
        offset: usize,
        it: &'static str,
        en: &'static str,
    ) -> Self {
        let mut p = Self::base(key, code, offset, Kind::Hhmm, Class::Caution, it, en);
        p.width = 4;
        p.max = 2359;
        p.relevant_if = Some(Relevance::OutputMode(2));
        p.note = "Le fasce sono ignorate dal regolatore senza pannello di visualizzazione (PDF, non provato qui).";
        p
    }
    const fn rel(mut self, r: Relevance) -> Self {
        self.relevant_if = Some(r);
        self
    }
    const fn note(mut self, n: &'static str) -> Self {
        self.note = n;
        self
    }
}

const fn ev(value: u8, it: &'static str, en: &'static str) -> EnumValue {
    EnumValue {
        value,
        label: Label { it, en },
    }
}

const BATTERY_TYPES: &[EnumValue] = &[
    ev(0, "Senza manutenzione (AGM)", "Maintenance-free (AGM)"),
    ev(1, "Gel", "Gel"),
    ev(2, "Acido libero", "Flooded"),
    ev(3, "Litio", "Lithium"),
];
const OUTPUT_MODES: &[EnumValue] = &[
    ev(0, "Spenta", "Off"),
    ev(1, "Automatica", "Automatic"),
    ev(2, "A orario", "Timed"),
    ev(3, "Crepuscolare", "Dusk to dawn"),
    ev(4, "Controllo remoto", "Remote control"),
];
const SCHEDULE_FLAGS: &[EnumValue] = &[ev(1, "Fascia 1", "Slot 1"), ev(2, "Fascia 2", "Slot 2")];

const DUSK: Relevance = Relevance::OutputMode(3);

/// Parametri scrivibili con `D0`, ordinati per codice. Aggiungere un parametro = una riga.
pub static PARAMS: [Param; 18] = [
    Param::enumeration("battery_type", 0x09, 3, Class::Critical, "Tipo di batteria", "Battery type", BATTERY_TYPES),
    Param::enumeration("output_mode", 0x0C, 6, Class::Critical, "Modalità uscita DC", "DC output mode", OUTPUT_MODES)
        .note("4 (remoto) si scrive con D0 ma B2 lo mostra solo fino a 3; C0 03/04 agiscono solo con 4 (ipotesi del PDF)."),
    {
        let mut p = Param::enumeration("schedule_flags", 0x12, 24, Class::Caution, "Fasce orarie attive", "Active time slots", SCHEDULE_FLAGS);
        p.kind = Kind::Flags;
        p.max = 3;
        p.relevant_if = Some(Relevance::OutputMode(2));
        p
    },
    Param::volt("charge_voltage", 0x21, 11, Class::Danger, "Tensione di carica", "Charge voltage")
        .rel(Relevance::ManualNonLithium)
        .note("Ignorata con litio o riconoscimento automatico."),
    Param::volt("float_voltage", 0x22, 13, Class::Danger, "Tensione di mantenimento", "Float voltage"),
    Param::volt("cutoff_voltage", 0x23, 15, Class::Critical, "Stacco per batteria scarica", "Low-voltage cutoff"),
    Param::amp("max_charge_current", 0x25, 19, Class::Danger, "Corrente massima di carica", "Maximum charge current")
        .note("Non oltre il limite hardware letto in B2."),
    Param::volt("reconnect_voltage", 0x26, 25, Class::Critical, "Riaggancio dopo lo stacco", "Reconnect voltage"),
    Param::volt("overvoltage", 0x27, 27, Class::Danger, "Protezione da sovratensione", "Overvoltage protection"),
    Param::volt("overvoltage_recover", 0x28, 29, Class::Danger, "Rientro da sovratensione", "Overvoltage recovery"),
    Param::int("dusk_on_voltage", 0x29, 31, "V", "Crepuscolare: accensione", "Dusk: switch-on").rel(DUSK).note("Volt interi del pannello."),
    Param::int("dusk_off_voltage", 0x2A, 33, "V", "Crepuscolare: spegnimento", "Dusk: switch-off").rel(DUSK).note("Volt interi del pannello."),
    Param::int("delay_on", 0x2B, 35, "s", "Ritardo di accensione", "Switch-on delay").rel(DUSK),
    Param::int("delay_off", 0x2C, 37, "s", "Ritardo di spegnimento", "Switch-off delay").rel(DUSK),
    Param::hhmm("slot1_on", 0x2D, 39, "Fascia 1: accensione", "Slot 1: on"),
    Param::hhmm("slot1_off", 0x2E, 43, "Fascia 1: spegnimento", "Slot 1: off"),
    Param::hhmm("slot2_on", 0x2F, 47, "Fascia 2: accensione", "Slot 2: on"),
    Param::hhmm("slot2_off", 0x30, 51, "Fascia 2: spegnimento", "Slot 2: off"),
];

/// Comando immediato `C0`.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Command {
    pub key: &'static str,
    pub action: u8,
    pub class: Class,
    /// Esiste solo con durata (ARCHITETTURA §6.1).
    pub timed_only: bool,
    pub label: Label,
    pub note: &'static str,
}

const fn cmd(
    key: &'static str,
    action: Action,
    class: Class,
    timed_only: bool,
    it: &'static str,
    en: &'static str,
    note: &'static str,
) -> Command {
    Command {
        key,
        action: action as u8,
        class,
        timed_only,
        label: Label { it, en },
        note,
    }
}

/// Comandi `C0 01..06`.
pub static COMMANDS: [Command; 6] = [
    cmd(
        "allow_charge",
        Action::AllowCharge,
        Class::Safe,
        false,
        "Consenti la carica",
        "Allow charging",
        "",
    ),
    cmd(
        "block_charge",
        Action::BlockCharge,
        Class::Danger,
        true,
        "Blocca la carica",
        "Block charging",
        "Solo a tempo: alla scadenza parte C0 01.",
    ),
    cmd(
        "load_on",
        Action::LoadOnAfterOff,
        Class::Critical,
        false,
        "Accendi l'uscita DC",
        "Switch DC output on",
        "Agisce solo con modalità uscita 4 (ipotesi del PDF, non provato).",
    ),
    cmd(
        "load_off",
        Action::LoadOff,
        Class::Critical,
        true,
        "Spegni l'uscita DC",
        "Switch DC output off",
        "Solo a tempo; agisce solo con modalità uscita 4 (non provato).",
    ),
    cmd(
        "silence_buzzer",
        Action::SilenceBuzzer,
        Class::Safe,
        false,
        "Silenzia il cicalino",
        "Silence buzzer",
        "Ritorna con un nuovo guasto.",
    ),
    cmd(
        "backlight",
        Action::Backlight,
        Class::Safe,
        false,
        "Retroilluminazione",
        "Backlight",
        "Si spegne dopo 1 minuto.",
    ),
];

/// Limiti di configurazione del servizio (più stretti di quelli del regolatore; cambiano solo sul server).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Range {
    pub min: i64,
    pub max: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Limits {
    pub charge_cv: Range,
    pub float_cv: Range,
    pub cutoff_cv: Range,
    /// Il riaggancio deve superare lo stacco di più di questo margine.
    pub reconnect_margin_cv: i64,
    /// La sovratensione deve superare la carica di più di questo margine.
    pub overvoltage_margin_cv: i64,
}

impl Default for Limits {
    /// Batteria gel 12 V (ARCHITETTURA §6).
    fn default() -> Self {
        Self {
            charge_cv: Range {
                min: 1400,
                max: 1470,
            },
            float_cv: Range {
                min: 1350,
                max: 1390,
            },
            cutoff_cv: Range {
                min: 1050,
                max: 1180,
            },
            reconnect_margin_cv: 50,
            overvoltage_margin_cv: 50,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ValidationError {
    UnknownKey(String),
    /// Codice assente dal registro (anche `0A` e `11`): dentro, il motivo detto dal codec.
    UnknownCode(u8),
    Forbidden(BuildError),
    OutOfProtocol {
        min: i64,
        max: i64,
        value: i64,
    },
    BadStep {
        step: i64,
        value: i64,
    },
    NotInSet {
        value: i64,
    },
    BadTime {
        value: i64,
    },
    /// Fuori dai limiti effettivi: configurazione e vincoli con le altre impostazioni correnti.
    OutsideLimits {
        min: i64,
        max: i64,
        value: i64,
    },
}

impl std::fmt::Display for ValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownKey(k) => write!(f, "parametro `{k}` sconosciuto"),
            Self::UnknownCode(c) => write!(f, "codice {c:#04x} non presente nel registro"),
            Self::Forbidden(e) => write!(f, "{e}"),
            Self::OutOfProtocol { min, max, value } => write!(f, "{value} fuori dai limiti del protocollo ({min}..={max})"),
            Self::BadStep { step, value } => write!(f, "{value} non è multiplo di {step}"),
            Self::NotInSet { value } => write!(f, "{value} non è fra i valori ammessi"),
            Self::BadTime { value } => write!(f, "{value} non è un orario hhmm valido"),
            Self::OutsideLimits { min, max, value } => write!(
                f,
                "{value} fuori dai limiti effettivi ({min}..={max}: configurazione e vincoli con le altre impostazioni)"
            ),
        }
    }
}

impl std::error::Error for ValidationError {}

pub fn lookup(key: &str) -> Option<&'static Param> {
    PARAMS.iter().find(|p| p.key == key)
}

pub fn lookup_code(code: u8) -> Option<&'static Param> {
    PARAMS.iter().find(|p| p.code == code)
}

pub fn command(key: &str) -> Option<&'static Command> {
    COMMANDS.iter().find(|c| c.key == key)
}

fn hhmm(t: Time) -> i64 {
    i64::from(t.hour) * 100 + i64::from(t.minute)
}

/// Valore attuale di un parametro nelle impostazioni lette (`None` se la chiave non esiste).
pub fn current_value(key: &str, s: &Settings) -> Option<i64> {
    let p = lookup(key)?;
    Some(match p.code {
        0x09 => s.battery_type.into(),
        0x0C => s.output_mode.into(),
        0x12 => s.schedule_flags.into(),
        0x21 => s.charge_cv.into(),
        0x22 => s.float_cv.into(),
        0x23 => s.cutoff_cv.into(),
        0x25 => s.max_charge_ca.into(),
        0x26 => s.reconnect_cv.into(),
        0x27 => s.overvoltage_cv.into(),
        0x28 => s.overvoltage_recover_cv.into(),
        0x29 => s.dusk_on_v.into(),
        0x2A => s.dusk_off_v.into(),
        0x2B => s.delay_on_s.into(),
        0x2C => s.delay_off_s.into(),
        0x2D => hhmm(s.slots[0]),
        0x2E => hhmm(s.slots[1]),
        0x2F => hhmm(s.slots[2]),
        0x30 => hhmm(s.slots[3]),
        _ => return None,
    })
}

/// Le impostazioni dopo la scrittura di `value` in `key`: serve a validare un piano a più passi passo dopo passo.
pub fn with_value(key: &str, value: i64, s: &Settings) -> Settings {
    let mut n = *s;
    let Some(p) = lookup(key) else { return n };
    let t = || Time {
        hour: (value / 100) as u8,
        minute: (value % 100) as u8,
    };
    match p.code {
        0x09 => n.battery_type = value as u8,
        0x0C => n.output_mode = value as u8,
        0x12 => n.schedule_flags = value as u8,
        0x21 => n.charge_cv = value as u16,
        0x22 => n.float_cv = value as u16,
        0x23 => n.cutoff_cv = value as u16,
        0x25 => n.max_charge_ca = value as u16,
        0x26 => n.reconnect_cv = value as u16,
        0x27 => n.overvoltage_cv = value as u16,
        0x28 => n.overvoltage_recover_cv = value as u16,
        0x29 => n.dusk_on_v = value as u16,
        0x2A => n.dusk_off_v = value as u16,
        0x2B => n.delay_on_s = value as u16,
        0x2C => n.delay_off_s = value as u16,
        0x2D => n.slots[0] = t(),
        0x2E => n.slots[1] = t(),
        0x2F => n.slots[2] = t(),
        0x30 => n.slots[3] = t(),
        _ => {}
    }
    n
}

fn within(r: Range, lo: i64, hi: i64) -> (i64, i64) {
    (r.min.max(lo), r.max.min(hi))
}

/// Intervallo effettivo di un parametro: protocollo ∩ configurazione ∩ vincoli incrociati con `s`.
pub fn effective_range(p: &Param, s: &Settings, l: &Limits) -> (i64, i64) {
    let (mut lo, mut hi) = (p.min, p.max);
    let mut cap = |r: (i64, i64)| {
        lo = lo.max(r.0);
        hi = hi.min(r.1);
    };
    match p.code {
        0x21 => {
            cap(within(l.charge_cv, i64::MIN, i64::MAX));
            cap((
                i64::MIN,
                i64::from(s.overvoltage_cv) - l.overvoltage_margin_cv - 1,
            ));
        }
        0x22 => cap(within(l.float_cv, i64::MIN, i64::MAX)),
        0x23 => {
            cap(within(l.cutoff_cv, i64::MIN, i64::MAX));
            cap((
                i64::MIN,
                i64::from(s.reconnect_cv) - l.reconnect_margin_cv - 1,
            ));
        }
        0x25 => cap((i64::MIN, i64::from(s.hw_max_ca))),
        0x26 => cap((i64::from(s.cutoff_cv) + l.reconnect_margin_cv + 1, i64::MAX)),
        0x27 => cap((
            i64::from(s.charge_cv) + l.overvoltage_margin_cv + 1,
            i64::MAX,
        )),
        _ => {}
    }
    (lo, hi)
}

fn encode(p: &Param, v: i64) -> WriteData {
    match (p.kind, p.width) {
        (Kind::Hhmm, _) => {
            let (h, m) = ((v / 100) as u8, (v % 100) as u8);
            WriteData::U32(u32::from_be_bytes([h / 10, h % 10, m / 10, m % 10]))
        }
        (_, 1) => WriteData::U8(v as u8),
        (_, 2) => WriteData::U16(v as u16),
        _ => WriteData::U32(v as u32),
    }
}

impl Param {
    /// Controlla `value` contro il protocollo, la configurazione e le impostazioni correnti.
    pub fn validate(&self, value: i64, s: &Settings, l: &Limits) -> Result<Write, ValidationError> {
        if value < self.min || value > self.max {
            return Err(ValidationError::OutOfProtocol {
                min: self.min,
                max: self.max,
                value,
            });
        }
        if (value - self.min) % self.step != 0 {
            return Err(ValidationError::BadStep {
                step: self.step,
                value,
            });
        }
        match self.kind {
            Kind::Enum if !self.values.iter().any(|e| i64::from(e.value) == value) => {
                return Err(ValidationError::NotInSet { value });
            }
            Kind::Hhmm if value / 100 > 23 || value % 100 > 59 => {
                return Err(ValidationError::BadTime { value });
            }
            _ => {}
        }
        let (min, max) = effective_range(self, s, l);
        if value < min || value > max {
            return Err(ValidationError::OutsideLimits { min, max, value });
        }
        Write::new(self.code, encode(self, value)).map_err(ValidationError::Forbidden)
    }
}

pub fn validate(key: &str, value: i64, s: &Settings, l: &Limits) -> Result<Write, ValidationError> {
    lookup(key)
        .ok_or_else(|| ValidationError::UnknownKey(key.to_owned()))?
        .validate(value, s, l)
}

pub fn validate_code(
    code: u8,
    value: i64,
    s: &Settings,
    l: &Limits,
) -> Result<Write, ValidationError> {
    match lookup_code(code) {
        Some(p) => p.validate(value, s, l),
        // Per un codice fuori dal registro il codec dice se è vietato o solo sconosciuto.
        None => Err(match Write::new(code, WriteData::U8(0)) {
            Err(e @ BuildError::ForbiddenParam(_)) => ValidationError::Forbidden(e),
            _ => ValidationError::UnknownCode(code),
        }),
    }
}

#[derive(Serialize)]
struct SchemaParam<'a> {
    #[serde(flatten)]
    param: &'a Param,
    current: Option<i64>,
    relevant: bool,
    effective_min: i64,
    effective_max: i64,
}

#[derive(Serialize)]
struct Schema<'a> {
    params: Vec<SchemaParam<'a>>,
    commands: &'a [Command],
    limits: &'a Limits,
}

/// Schema per `GET /device/schema`: tabella, valore attuale, pertinenza e limiti effettivi.
pub fn schema_json(s: &Settings, l: &Limits) -> serde_json::Value {
    let params = PARAMS
        .iter()
        .map(|p| {
            let (effective_min, effective_max) = effective_range(p, s, l);
            SchemaParam {
                param: p,
                current: current_value(p.key, s),
                relevant: p.relevant_if.is_none_or(|r| r.applies(s)),
                effective_min,
                effective_max,
            }
        })
        .collect();
    serde_json::to_value(Schema {
        params,
        commands: &COMMANDS,
        limits: l,
    })
    .expect("schema serializzabile")
}

#[cfg(test)]
mod tests;
