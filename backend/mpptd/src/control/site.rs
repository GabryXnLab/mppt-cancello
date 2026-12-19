//! Impostazioni di sito dalla UI (be-81): interblocchi, cadenze del polling, tetto di traffico della SIM, limiti della
//! batteria e durate massime delle azioni a tempo. La base sono i parametri del modulo (`config`); sopra, le modifiche
//! dall'app, salvate nel `kv` (`site.overrides`) e rilette all'avvio: hanno la precedenza. Si cambiano solo con un piano
//! `site` (classe `critical`), che non manda nulla sul bus. `allow_load_control=true` resta rifiutato finché
//! `link_power` non è `battery`, come per le guardie (`unknown` vale `load`).

use std::time::Duration;

use ampinvt::registry::{Limits, Range};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::guard::{LinkPower, Site};
use super::Refusal;
use crate::poll::PollConfig;
use crate::store::{Store, StoreError};

pub const KV_KEY: &str = "site.overrides";
const MB: u64 = 1_000_000;
/// Limiti della batteria accettati dall'app (cV): un sistema a 12 V.
const CV_MIN: i64 = 900;
const CV_MAX: i64 = 1600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CvRange {
    pub min: i64,
    pub max: i64,
}

impl From<Range> for CvRange {
    fn from(r: Range) -> Self {
        Self {
            min: r.min,
            max: r.max,
        }
    }
}

impl From<CvRange> for Range {
    fn from(r: CvRange) -> Self {
        Self {
            min: r.min,
            max: r.max,
        }
    }
}

/// Valori effettivi, con gli stessi nomi in `GET /site` e nel piano.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SiteValues {
    pub link_power: LinkPower,
    pub allow_load_control: bool,
    /// Cadenza di `B3` a riposo (2..=3600 s).
    pub poll_idle_s: u64,
    /// Cadenza di `B3` con il live (1..=60 s, non oltre quella a riposo).
    pub poll_live_s: u64,
    /// Tetto mensile del traffico sul collegamento (SIM), MB: oltre, il live torna alla cadenza a riposo. 0 = nessuno.
    pub sim_monthly_cap_mb: u64,
    /// Limiti di configurazione in cV (900..=1600, min ≤ max).
    pub charge_range: CvRange,
    pub float_range: CvRange,
    pub cutoff_range: CvRange,
    /// Durate massime delle azioni a tempo (60..=86400 s).
    pub max_block_charge_s: i64,
    pub max_load_off_s: i64,
}

impl SiteValues {
    fn module(site: &Site, limits: &Limits, poll: &PollConfig) -> Self {
        Self {
            link_power: site.link_power,
            allow_load_control: site.allow_load_control,
            poll_idle_s: poll.idle.as_secs(),
            poll_live_s: poll.live.as_secs(),
            sim_monthly_cap_mb: poll.monthly_cap_bytes.map_or(0, |b| b / MB),
            charge_range: limits.charge_cv.into(),
            float_range: limits.float_cv.into(),
            cutoff_range: limits.cutoff_cv.into(),
            max_block_charge_s: site.max_block_charge_s,
            max_load_off_s: site.max_load_off_s,
        }
    }

    fn map(&self) -> Map<String, Value> {
        match serde_json::to_value(self) {
            Ok(Value::Object(m)) => m,
            _ => unreachable!("struttura con campi"),
        }
    }

    fn with(&self, app: &Map<String, Value>) -> Result<Self, serde_json::Error> {
        let mut m = self.map();
        m.extend(app.clone());
        serde_json::from_value(Value::Object(m))
    }
}

/// Un campo che cambia (valore effettivo o origine).
#[derive(Debug, Clone, PartialEq)]
pub struct Diff {
    pub field: String,
    pub before: Value,
    pub after: Value,
    /// `module` o `app` dopo il cambio.
    pub source: &'static str,
}

/// Il cambio controllato, in attesa di conferma.
#[derive(Debug, Clone, PartialEq)]
pub struct Proposal {
    /// Le modifiche dell'app al momento del piano: se cambiano prima dell'apply, si ripianifica.
    base: Map<String, Value>,
    app: Map<String, Value>,
    pub diffs: Vec<Diff>,
    pub warnings: Vec<String>,
}

/// Corpo del piano `site`: `{"set": {campo: valore, …}, "reset": ["campo", …]}`.
#[derive(Debug, Clone, Default, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SiteChange {
    /// Campi di `SiteValues` da impostare dall'app (un sottoinsieme).
    #[serde(default)]
    #[schema(value_type = Object)]
    pub set: Map<String, Value>,
    /// Campi che tornano al parametro del modulo.
    #[serde(default)]
    pub reset: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct SiteSettings {
    module: SiteValues,
    /// Modifiche dall'app: sottoinsieme dei campi di `SiteValues`, già controllate.
    app: Map<String, Value>,
    base_limits: Limits,
    base_poll: PollConfig,
}

impl Default for SiteSettings {
    fn default() -> Self {
        Self::new(Site::default(), Limits::default(), PollConfig::default())
    }
}

fn bounds(v: &SiteValues, field: &str) -> Result<(), String> {
    let within = |x: i64, lo: i64, hi: i64| {
        if (lo..=hi).contains(&x) {
            Ok(())
        } else {
            Err(format!("{field}: {x} fuori da {lo}..={hi}"))
        }
    };
    let cv = |r: CvRange| {
        if r.min > r.max {
            return Err(format!("{field}: minimo sopra il massimo"));
        }
        within(r.min, CV_MIN, CV_MAX).and(within(r.max, CV_MIN, CV_MAX))
    };
    let u = |x: u64| i64::try_from(x).unwrap_or(i64::MAX);
    match field {
        "poll_idle_s" => within(u(v.poll_idle_s), 2, 3600),
        "poll_live_s" => within(u(v.poll_live_s), 1, 60),
        "sim_monthly_cap_mb" => within(u(v.sim_monthly_cap_mb), 0, 1_000_000),
        "charge_range" => cv(v.charge_range),
        "float_range" => cv(v.float_range),
        "cutoff_range" => cv(v.cutoff_range),
        "max_block_charge_s" => within(v.max_block_charge_s, 60, 86_400),
        "max_load_off_s" => within(v.max_load_off_s, 60, 86_400),
        _ => Ok(()),
    }
}

impl SiteSettings {
    pub fn new(site: Site, limits: Limits, poll: PollConfig) -> Self {
        Self {
            module: SiteValues::module(&site, &limits, &poll),
            app: Map::new(),
            base_limits: limits,
            base_poll: poll,
        }
    }

    /// Con le modifiche salvate nel `kv`. Un valore illeggibile si scarta: restano i parametri del modulo.
    pub fn load(mut self, store: &Store) -> Result<Self, StoreError> {
        let Some(raw) = store.kv_get(KV_KEY)? else {
            return Ok(self);
        };
        match serde_json::from_str::<Map<String, Value>>(&raw)
            .and_then(|app| self.module.with(&app).map(|_| app))
        {
            Ok(app) => {
                if !app.is_empty() {
                    let keys: Vec<&str> = app.keys().map(String::as_str).collect();
                    eprintln!(
                        "impostazioni di sito dall'app (precedenza sui parametri del modulo): {}",
                        keys.join(", ")
                    );
                }
                self.app = app;
            }
            Err(e) => eprintln!("{KV_KEY} illeggibile, valgono i parametri del modulo: {e}"),
        }
        Ok(self)
    }

    pub fn current(&self) -> SiteValues {
        self.module
            .with(&self.app)
            .expect("modifiche controllate prima di salvarle")
    }

    pub fn site(&self) -> Site {
        let v = self.current();
        Site {
            link_power: v.link_power,
            allow_load_control: v.allow_load_control,
            max_block_charge_s: v.max_block_charge_s,
            max_load_off_s: v.max_load_off_s,
        }
    }

    pub fn limits(&self) -> Limits {
        let v = self.current();
        Limits {
            charge_cv: v.charge_range.into(),
            float_cv: v.float_range.into(),
            cutoff_cv: v.cutoff_range.into(),
            ..self.base_limits
        }
    }

    pub fn poll(&self) -> PollConfig {
        let v = self.current();
        PollConfig {
            idle: Duration::from_secs(v.poll_idle_s),
            live: Duration::from_secs(v.poll_live_s),
            monthly_cap_bytes: (v.sim_monthly_cap_mb > 0)
                .then(|| v.sim_monthly_cap_mb.saturating_mul(MB)),
            ..self.base_poll.clone()
        }
    }

    fn source(&self, field: &str) -> &'static str {
        if self.app.contains_key(field) {
            "app"
        } else {
            "module"
        }
    }

    /// Corpo di `GET /site`: i valori effettivi, `sources` (campo → `module`|`app`) e `module` (i parametri del modulo).
    pub fn json(&self) -> Value {
        let mut m = self.current().map();
        let sources: Map<String, Value> = self
            .module
            .map()
            .keys()
            .map(|k| (k.clone(), json!(self.source(k))))
            .collect();
        m.insert("sources".into(), Value::Object(sources));
        m.insert("module".into(), Value::Object(self.module.map()));
        Value::Object(m)
    }

    /// Controlla il cambio sui valori che ne risulterebbero; non salva nulla.
    pub fn propose(&self, c: &SiteChange) -> Result<Proposal, Refusal> {
        let fields = self.module.map();
        for k in c.set.keys().chain(&c.reset) {
            if !fields.contains_key(k) {
                return Err(Refusal::new(
                    "unknown",
                    format!("campo di sito `{k}` sconosciuto"),
                ));
            }
        }
        if let Some(k) = c.reset.iter().find(|k| c.set.contains_key(*k)) {
            return Err(Refusal::new(
                "bad_request",
                format!("`{k}` è sia in set sia in reset"),
            ));
        }
        let mut app = self.app.clone();
        for k in &c.reset {
            app.remove(k);
        }
        app.extend(c.set.clone());
        let after = self
            .module
            .with(&app)
            .map_err(|e| Refusal::new("bad_request", format!("valore non valido: {e}")))?;
        for k in c.set.keys() {
            bounds(&after, k).map_err(|d| Refusal::new("limits", d))?;
        }
        if after.poll_live_s > after.poll_idle_s {
            return Err(Refusal::new(
                "limits",
                format!(
                    "poll_live_s ({}) sopra poll_idle_s ({}): il live non può essere più lento del riposo",
                    after.poll_live_s, after.poll_idle_s
                ),
            ));
        }
        if after.allow_load_control && after.link_power != LinkPower::Battery {
            return Err(Refusal::new(
                "interlock",
                format!(
                    "allow_load_control=true con link_power={}: router ed Elfin potrebbero stare sotto l'uscita LOAD \
                     (con `unknown` vale come `load`); spegnerla chiude il collegamento e nessuno la riaccende da remoto. \
                     Il controllo del carico si apre solo con link_power=battery, verificato sul posto (be-74)",
                    serde_json::to_value(after.link_power).unwrap_or_default().as_str().unwrap_or("?")
                ),
            ));
        }
        let (old, new) = (self.current().map(), after.map());
        let diffs: Vec<Diff> = fields
            .keys()
            .filter(|k| old[*k] != new[*k] || self.app.contains_key(*k) != app.contains_key(*k))
            .map(|k| Diff {
                field: k.clone(),
                before: old[k].clone(),
                after: new[k].clone(),
                source: if app.contains_key(k) { "app" } else { "module" },
            })
            .collect();
        if diffs.is_empty() {
            return Err(Refusal::new("empty", "nessun cambiamento"));
        }
        let mut warnings = vec![];
        if after.allow_load_control && !self.current().allow_load_control {
            warnings.push(
                "allow_load_control: il carico (e il collegamento, se sta sotto LOAD) diventa comandabile da remoto"
                    .into(),
            );
        }
        if diffs.iter().any(|d| d.source == "app") {
            warnings.push(
                "i valori dall'app hanno la precedenza sui parametri del modulo anche dopo un riavvio: per tornare al modulo, `reset`"
                    .into(),
            );
        }
        Ok(Proposal {
            base: self.app.clone(),
            app,
            diffs,
            warnings,
        })
    }

    /// Salva le modifiche nel `kv` e le rende effettive; rifiuta se sono cambiate dopo il piano.
    pub fn commit(&mut self, store: &Store, p: &Proposal) -> Result<(), Refusal> {
        if self.app != p.base {
            return Err(Refusal::new(
                "settings_changed",
                "impostazioni di sito cambiate dopo il piano: ripianifica",
            ));
        }
        store
            .kv_set(KV_KEY, &Value::Object(p.app.clone()).to_string())
            .map_err(|e| Refusal::new("store", e.to_string()))?;
        self.app = p.app.clone();
        Ok(())
    }
}

#[cfg(test)]
mod tests;
