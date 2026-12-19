//! Forme delle risposte e dei dati degli eventi SSE, descritte per lo schema. I tipi di richiesta (regole, macro,
//! script, piani) sono quelli veri del codice; le risposte sono costruite con `json!` negli handler, quindi qui le
//! rispecchiano a mano; `tests/it/openapi_conforme.rs` valida le risposte vere del servizio demo contro questo schema.
//! Un campo `Object` è a forma libera davvero (registro, valori del regolatore).

#![allow(dead_code)] // tipi solo per lo schema: nessuno li costruisce

use serde_json::Value;
use utoipa::ToSchema;

use crate::auto::macros::Macro;
use crate::auto::rules::Rule;
use crate::auto::script::Script;
use crate::control::guard::LinkPower;
use crate::control::site::{CvRange, SiteValues};
use crate::derive::Phase;

/// `application/problem+json` (RFC 9457). Alcune rotte aggiungono `code`; i 403 dell'autenticazione (be-83) sempre:
/// `role` (ruolo insufficiente), `no_role`, `recent` (rifai il login), `aal2` (serve il TOTP), `user_only`.
#[derive(ToSchema)]
pub struct Problem {
    #[schema(example = "about:blank")]
    pub r#type: String,
    pub title: String,
    pub status: u16,
    pub detail: String,
    pub code: Option<String>,
}

#[derive(ToSchema)]
pub struct Health {
    #[schema(example = "ok")]
    pub status: String,
    /// `offline`, `online` o `silent`.
    pub link: String,
}

#[derive(ToSchema)]
pub struct Meta {
    pub name: String,
    pub version: String,
    pub schema_version: Option<i64>,
    pub tz: String,
    pub started_at: i64,
}

/// Chi è il chiamante: `kind` = `user` (con `sub`, `iat`, `aal`) o `token` (con `id`, `name`).
#[derive(ToSchema)]
pub struct Me {
    pub kind: String,
    pub role: Option<String>,
    pub sub: Option<String>,
    pub iat: Option<i64>,
    pub aal: Option<String>,
    pub id: Option<i64>,
    pub name: Option<String>,
}

/// Misure in unità SI.
#[derive(ToSchema)]
pub struct Sample {
    pub ts: Option<i64>,
    pub age_s: Option<i64>,
    pub stale: bool,
    pub batt_v: f64,
    pub pv_v: f64,
    pub charge_a: f64,
    pub temp_int_c: f64,
    pub temp_batt_c: f64,
    pub today_wh: i64,
    pub total_wh: i64,
    pub alarms: i64,
    pub charge_bits: i64,
    pub output_bits: i64,
}

#[derive(ToSchema)]
pub struct Derived {
    pub power_w: Option<f64>,
    pub phase: Option<Phase>,
    pub day_energy_wh: Option<f64>,
    pub clock_drift_s: Option<i64>,
}

#[derive(ToSchema)]
pub struct StateLink {
    /// `offline`, `online` o `silent`.
    pub status: String,
    pub identity_ok: bool,
}

#[derive(ToSchema)]
pub struct SettingsValues {
    pub age_s: Option<i64>,
    /// Impostazioni decodificate (`B2`), chiavi del registro.
    #[schema(value_type = Object)]
    pub values: Value,
}

#[derive(ToSchema)]
pub struct State {
    pub link: StateLink,
    pub sample: Option<Sample>,
    pub derived: Option<Derived>,
    pub settings: Option<SettingsValues>,
    /// Avvisi aperti, i più recenti in testa (be-78).
    pub alerts: Vec<Alert>,
    /// Azioni a tempo in corso (be-77).
    pub timed: Vec<Timed>,
    pub last_error: Option<String>,
}

/// Azione a tempo (be-77): `C0 02`/`C0 04` con durata e il comando di ritorno automatico alla scadenza `due`.
#[derive(ToSchema)]
pub struct Timed {
    pub id: i64,
    pub plan_id: String,
    pub actor: String,
    /// `block_charge` o `load_off`.
    pub key: String,
    /// `allow_charge` o `load_on`.
    pub revert_key: String,
    pub started: i64,
    pub due: i64,
    /// `armed` in attesa · `returned` riportata indietro · `return_failed` scaduta, ritorno non riuscito (ritenta ogni 60 s).
    pub state: TimedState,
    pub attempts: i64,
    pub last_try: Option<i64>,
    pub detail: String,
}

#[derive(ToSchema)]
#[schema(rename_all = "snake_case")]
pub enum TimedState {
    Armed,
    Returned,
    ReturnFailed,
}

#[derive(ToSchema)]
pub struct TimedList {
    pub items: Vec<Timed>,
}

#[derive(ToSchema)]
pub struct Bytes {
    pub tx: u64,
    pub rx: u64,
}

#[derive(ToSchema)]
pub struct Link {
    pub status: String,
    pub identity_ok: bool,
    pub bytes: Bytes,
    pub rejected: u64,
    pub intruders: u64,
    /// Conteggio per esito (`ok`, `checksum`, `timeout`, `resync`) sull'anello recente.
    pub frames: std::collections::BTreeMap<String, u64>,
}

#[derive(ToSchema)]
pub struct Frame {
    pub unix_ms: u64,
    /// `tx` o `rx`.
    pub dir: String,
    pub hex: String,
    pub outcome: String,
}

#[derive(ToSchema)]
pub struct Frames {
    pub frames: Vec<Frame>,
}

#[derive(ToSchema)]
pub struct SettingsHistoryItem {
    pub ts: i64,
    /// `poll`, `post_write` o `external`.
    pub source: String,
    #[schema(value_type = Object)]
    pub decoded: Value,
}

#[derive(ToSchema)]
pub struct SettingsHistory {
    pub items: Vec<SettingsHistoryItem>,
    pub next_before: Option<i64>,
}

#[derive(ToSchema)]
pub struct Requested {
    pub requested: bool,
}

/// Esito di `POST /link/identity/confirm`: `action_id` nullo se l'identità era già confermata.
#[derive(ToSchema)]
pub struct IdentityConfirmed {
    pub identity_ok: bool,
    pub action_id: Option<i64>,
}

/// Storico colonnare: `t[]` più una colonna per serie (`min/avg/max`), con i buchi espliciti.
#[derive(ToSchema)]
pub struct History {
    pub from: i64,
    pub to: i64,
    pub t: Vec<i64>,
    /// `raw`, `1m`, `1h`, `1d` o `<n>s`.
    pub step: String,
    /// Ampiezza del passo in secondi; 0 per `raw`.
    pub step_s: i64,
    pub source: HistorySource,
    /// Intervallo oltre il quale due campioni contigui aprono un buco.
    pub gap_s: i64,
    #[schema(value_type = Object)]
    pub series: Value,
    #[schema(value_type = Vec<Object>)]
    pub gaps: Vec<Value>,
}

/// Da dove vengono i punti di `GET /history`.
#[derive(ToSchema, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySource {
    Samples,
    #[serde(rename = "rollup_1m")]
    Rollup1m,
    #[serde(rename = "rollup_1h")]
    Rollup1h,
}

/// `GET /history/days`: una riga per giorno locale.
#[derive(ToSchema)]
pub struct DaysRows {
    pub from: String,
    pub to: String,
    #[schema(value_type = Vec<Object>)]
    pub days: Vec<Value>,
}

/// `GET /energy`: una riga per giorno, mese o anno.
#[derive(ToSchema)]
pub struct EnergyRows {
    /// `day`, `month` o `year`.
    pub by: String,
    #[schema(value_type = Vec<Object>)]
    pub items: Vec<Value>,
}

#[derive(ToSchema)]
pub struct Member {
    pub sub: String,
    pub role: String,
    pub label: Option<String>,
    pub added_by: Option<String>,
    pub added_at: Option<i64>,
}

#[derive(ToSchema)]
pub struct Members {
    pub members: Vec<Member>,
}

/// `PUT /members`: `sub` dell'utente Hestia e ruolo (`viewer`, `operator`, `admin`).
#[derive(ToSchema)]
pub struct MemberBody {
    pub sub: String,
    /// `null` toglie il membro (risposta `204`).
    pub role: Option<String>,
    pub label: Option<String>,
}

#[derive(ToSchema)]
pub struct TokenInfo {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub created_by: Option<String>,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub last_used: Option<i64>,
}

#[derive(ToSchema)]
pub struct Tokens {
    pub tokens: Vec<TokenInfo>,
}

#[derive(ToSchema)]
pub struct TokenBody {
    pub name: String,
    /// `viewer` o `operator`: un token non è mai admin.
    pub role: String,
    /// Da 1 a 366 (default 366).
    pub ttl_days: Option<i64>,
}

/// Il token in chiaro compare solo qui.
#[derive(ToSchema)]
pub struct TokenCreated {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub expires_at: i64,
    pub token: String,
}

#[derive(ToSchema)]
pub struct Alert {
    pub id: i64,
    pub key: String,
    pub state: String,
    pub priority: String,
    pub title: String,
    pub body: String,
    pub opened_at: i64,
    pub last_sent: Option<i64>,
    pub resolved_at: Option<i64>,
    pub repeats: i64,
    pub suppressed: i64,
    /// Presa visione (`POST /alerts/{id}/ack`): istante e attore della prima conferma.
    pub acked_at: Option<i64>,
    pub acked_by: Option<String>,
}

#[derive(ToSchema)]
pub struct Alerts {
    pub alerts: Vec<Alert>,
}

#[derive(ToSchema)]
pub struct NotifyChannel {
    pub channel: String,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(ToSchema)]
pub struct NotifyTest {
    pub ok: bool,
    pub channels: Vec<NotifyChannel>,
}

#[derive(ToSchema)]
pub struct UnmappedByte {
    pub offset: u32,
    #[schema(example = "01")]
    pub hex: String,
}

#[derive(ToSchema)]
pub struct DeviceInfo {
    /// Secondi dalla lettura del `B1` in cache.
    pub age_s: i64,
    pub read_at: i64,
    pub model_code: u8,
    pub address: u8,
    /// 1=1200 2=2400 3=4800 4=9600.
    pub baud_code: u8,
    /// Le impostazioni come in `/settings` (`values`).
    #[schema(value_type = Object)]
    pub settings: Value,
    /// Byte di `B1` che la mappa non conosce.
    pub unmapped: Vec<UnmappedByte>,
    /// Il frame intero in hex.
    pub frame: String,
}

#[derive(ToSchema)]
pub struct NotifyChannelPrefs {
    #[schema(example = "ntfy")]
    pub channel: String,
    /// Il canale ha indirizzo e segreti nella configurazione del servizio.
    pub configured: bool,
    pub enabled: bool,
    #[schema(example = "low")]
    pub min_priority: crate::notify::Priority,
    /// Secondi minimi fra due invii sul canale.
    pub min_gap_s: i64,
}

#[derive(ToSchema)]
pub struct NotifyChannels {
    pub channels: Vec<NotifyChannelPrefs>,
}

#[derive(ToSchema)]
pub struct NotifyChannelPatch {
    #[schema(example = "ntfy")]
    pub channel: String,
    pub enabled: Option<bool>,
    pub min_priority: Option<crate::notify::Priority>,
    /// 0..86400.
    pub min_gap_s: Option<i64>,
}

#[derive(ToSchema)]
pub struct NotifyChannelsBody {
    pub channels: Vec<NotifyChannelPatch>,
}

#[derive(ToSchema)]
pub struct PlanRequires {
    pub role: String,
    pub confirm: bool,
    pub phrase: bool,
    pub recent: bool,
    pub aal2: bool,
}

#[derive(ToSchema)]
pub struct PlanStep {
    pub key: String,
    /// `safe`, `caution`, `danger` o `critical`.
    pub class: String,
    pub frame: String,
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub duration_s: Option<i64>,
}

/// Piano di azioni in attesa di conferma (ARCHITETTURA §6).
#[derive(ToSchema)]
pub struct Plan {
    pub id: String,
    pub actor: String,
    pub created: i64,
    pub expires: i64,
    pub class: String,
    pub requires: PlanRequires,
    /// Frase da riscrivere per applicare, quando la classe la chiede.
    pub phrase: Option<String>,
    pub warnings: Vec<String>,
    #[schema(value_type = Option<Object>)]
    pub flow: Option<Value>,
    /// Vuoto in un piano `site`.
    pub steps: Vec<PlanStep>,
    /// Solo nei piani `site` (be-81): i campi che cambiano.
    pub site: Option<Vec<SiteDiff>>,
}

/// Un campo delle impostazioni di sito che cambia valore o origine.
#[derive(ToSchema)]
pub struct SiteDiff {
    pub field: String,
    #[schema(value_type = Object)]
    pub before: Value,
    #[schema(value_type = Object)]
    pub after: Value,
    /// `module` o `app` dopo il cambio.
    pub source: String,
}

/// `GET /site` (be-81): i valori in vigore (campi di `SiteValues`), più `sources` e i parametri del modulo.
#[derive(ToSchema)]
pub struct SiteSettings {
    pub link_power: LinkPower,
    pub allow_load_control: bool,
    pub poll_idle_s: u64,
    pub poll_live_s: u64,
    /// MB al mese sul collegamento; 0 = nessun tetto.
    pub sim_monthly_cap_mb: u64,
    pub charge_range: CvRange,
    pub float_range: CvRange,
    pub cutoff_range: CvRange,
    pub max_block_charge_s: i64,
    pub max_load_off_s: i64,
    /// Campo → `module` (parametro del modulo) o `app` (modifica dall'app, ha la precedenza).
    pub sources: std::collections::BTreeMap<String, String>,
    pub module: SiteValues,
}

/// `POST /raw`: un frame in esadecimale; i comandi vietati li rifiuta il codec.
#[derive(ToSchema)]
pub struct RawBody {
    #[schema(example = "01 B3 01 00 00 00 00 B5")]
    pub hex: String,
}

#[derive(ToSchema)]
pub struct AppliedStep {
    pub key: Option<String>,
    /// `applied`, `unverified`, `rejected`, `failed` o `skipped`.
    pub state: String,
    pub detail: Option<String>,
    pub rx: Option<String>,
    pub observed: Option<i64>,
    pub action_id: Option<i64>,
}

/// Esito dell'applicazione di un piano semplice.
#[derive(ToSchema)]
pub struct Applied {
    pub plan_id: String,
    pub state: String,
    pub steps: Vec<AppliedStep>,
    /// Id delle azioni a tempo armate dal piano.
    pub timed: Vec<i64>,
}

#[derive(ToSchema, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplyState {
    Running,
}

/// Un piano con un flusso (macro) parte in background: 202, l'esito arriva dagli eventi `rule` e `action`.
#[derive(ToSchema)]
pub struct ApplyStarted {
    pub plan_id: String,
    pub macro_id: Option<String>,
    pub state: ApplyState,
    pub steps: u32,
}

#[derive(ToSchema)]
pub struct ActionRow {
    pub id: i64,
    pub ts: i64,
    pub plan_id: Option<String>,
    pub step: Option<i64>,
    pub actor: String,
    pub origin: Option<String>,
    /// `command`, `write`, `clock`, `raw` o `site` (impostazioni di sito: `tx` vuoto, valori in `detail`).
    pub kind: String,
    pub key: Option<String>,
    pub class: String,
    pub tx: Option<String>,
    pub rx: Option<String>,
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub observed: Option<i64>,
    pub duration_s: Option<i64>,
    pub state: String,
    pub detail: Option<String>,
}

#[derive(ToSchema)]
pub struct Actions {
    pub items: Vec<ActionRow>,
    pub link: String,
}

#[derive(ToSchema)]
pub struct ProfileChange {
    pub key: String,
    pub current: Option<i64>,
    pub profile: i64,
    pub class: String,
}

#[derive(ToSchema)]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Chiave del registro → valore intero.
    #[schema(value_type = Object)]
    pub values: Value,
    pub builtin: bool,
    pub updated_at: Option<i64>,
    pub updated_by: Option<String>,
    /// Differenze dal regolatore; assente finché le impostazioni non sono state lette.
    pub diff: Option<Vec<ProfileChange>>,
}

#[derive(ToSchema)]
pub struct Profiles {
    pub items: Vec<Profile>,
}

#[derive(ToSchema)]
pub struct ProfileBody {
    pub name: String,
    #[schema(value_type = Object)]
    pub values: Value,
}

/// Nel corpo di `POST`/`PUT` di regole, macro e script, accanto ai campi dell'oggetto.
#[derive(ToSchema)]
pub struct EnabledFlag {
    /// Accendere è da admin.
    pub enabled: Option<bool>,
}

/// Una regola salvata con il suo stato; `rule` è nullo se il JSON salvato non si legge più (`error` dice perché).
#[derive(ToSchema)]
pub struct RuleItem {
    pub id: String,
    pub enabled: bool,
    pub rule: Option<Rule>,
    pub error: Option<String>,
}

#[derive(ToSchema)]
pub struct Rules {
    pub items: Vec<RuleItem>,
}

#[derive(ToSchema)]
pub struct MacroItem {
    pub id: String,
    pub enabled: bool,
    pub r#macro: Option<Macro>,
    pub error: Option<String>,
}

#[derive(ToSchema)]
pub struct Macros {
    pub items: Vec<MacroItem>,
}

#[derive(ToSchema)]
pub struct ScriptItem {
    pub id: String,
    pub enabled: bool,
    pub script: Option<Script>,
    pub error: Option<String>,
}

#[derive(ToSchema)]
pub struct Scripts {
    pub items: Vec<ScriptItem>,
}

/// Un giro di regola, macro o script: la regola ha `rule_id` e `decision`, la macro `macro_id` e `state`, lo script
/// `script_id` e `decision`.
#[derive(ToSchema)]
pub struct Run {
    pub id: i64,
    pub ts: i64,
    pub rule_id: Option<String>,
    pub macro_id: Option<String>,
    pub script_id: Option<String>,
    /// `fire`, `resolve` o `held` (regole e script).
    pub decision: Option<String>,
    /// Esito della macro (stessi valori di `decision`).
    pub state: Option<String>,
    pub detail: Option<String>,
    pub action_ids: Vec<i64>,
}

#[derive(ToSchema)]
pub struct Runs {
    pub items: Vec<Run>,
}

#[derive(ToSchema, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleDecision {
    Nothing,
    Fire,
    Resolve,
    /// Avrebbe scattato, ma è nel cooldown.
    Held,
}

/// La regola sullo stato attuale, senza agire.
#[derive(ToSchema)]
pub struct RuleDryRun {
    pub rule_id: String,
    pub at: i64,
    pub decision: RuleDecision,
    pub conditions_hold: bool,
    pub note: Option<String>,
}

/// Anteprima di uno script: avvisi, piani che produrrebbe, log, errore.
#[derive(ToSchema)]
pub struct ScriptDryRun {
    pub script_id: String,
    pub at: i64,
    #[schema(value_type = Vec<Object>)]
    pub notices: Vec<Value>,
    pub plans: Vec<PlanPreview>,
    pub apply: Option<PlanPreview>,
    pub log: Vec<String>,
    pub error: Option<String>,
    pub elapsed_ms: Option<i64>,
}

#[derive(ToSchema)]
pub struct PlanPreviewStep {
    pub key: Option<String>,
    #[schema(value_type = Object)]
    pub before: Value,
    #[schema(value_type = Object)]
    pub after: Value,
}

/// Piano ridotto che una macro o uno script produrrebbe.
#[derive(ToSchema)]
pub struct PlanPreview {
    pub id: String,
    pub class: String,
    pub warnings: Vec<String>,
    pub steps: Vec<PlanPreviewStep>,
}

#[derive(ToSchema)]
pub struct Expect {
    #[schema(value_type = Object)]
    pub condition: Value,
    pub holds: bool,
}

/// `GET/POST /macros/{id}/dry-run`: il piano della macro sulle impostazioni attuali, senza eseguirlo.
#[derive(ToSchema)]
pub struct MacroDryRun {
    // I campi di `Plan`, più i tre in fondo.
    pub id: String,
    pub actor: String,
    pub created: i64,
    pub expires: i64,
    pub class: String,
    pub requires: PlanRequires,
    pub phrase: Option<String>,
    pub warnings: Vec<String>,
    #[schema(value_type = Option<Object>)]
    pub flow: Option<Value>,
    pub steps: Vec<PlanStep>,
    pub macro_id: String,
    pub total_wait_s: i64,
    pub expects: Vec<Expect>,
}

/// Le volte in cui la regola sarebbe scattata sullo storico.
#[derive(ToSchema)]
pub struct Replay {
    pub rule_id: String,
    pub from: i64,
    pub to: i64,
    pub samples: u64,
    pub fired: u64,
    #[schema(value_type = Vec<Object>)]
    pub hits: Vec<Value>,
}

#[derive(ToSchema)]
pub struct ScriptSource {
    pub source: String,
}

#[derive(ToSchema)]
pub struct ScriptCheck {
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(ToSchema)]
pub struct Automation {
    pub paused: bool,
    /// `null` se non in pausa o se la pausa è senza scadenza (`paused` true).
    pub paused_until: Option<i64>,
}

#[derive(ToSchema)]
pub struct PauseBody {
    /// Da 1 a 604800 (default 3600, operator); `null` = senza scadenza (solo admin con accesso recente, class
    /// `danger`: `paused` true e `paused_until` null; un avviso ogni 24 h finché dura).
    pub duration_s: Option<i64>,
}

// ---- Eventi SSE: ogni evento ha `id` crescente, nome (`event:`) e `data` JSON. ----

#[derive(ToSchema)]
pub struct SampleEventData {
    pub sample: Option<Sample>,
    pub derived: Derived,
}

#[derive(ToSchema)]
pub struct LinkEventData {
    /// `connected`, `replaced`, `intruder`, `rejected`, `disconnected` o `identity`.
    pub event: String,
    pub status: String,
    pub detail: Option<String>,
}

#[derive(ToSchema)]
pub struct SettingsEventData {
    #[schema(example = "external")]
    pub source: String,
}

#[derive(ToSchema)]
pub struct ActionEventData {
    pub plan_id: String,
    pub action_id: Option<i64>,
    pub step: u32,
    pub actor: String,
    pub key: Option<String>,
    pub class: String,
    pub state: String,
    pub detail: Option<String>,
    pub ts: i64,
    /// Solo per le azioni a tempo: armo, ritorno riuscito o fallito (be-77).
    pub timed: Option<Timed>,
}

#[derive(ToSchema)]
#[schema(rename_all = "snake_case")]
pub enum AlertEventKind {
    Open,
    Repeat,
    Resolve,
    Ack,
}

/// Apertura, ripetizione inviata, rientro o conferma di un avviso, con l'episodio dopo la modifica (be-78).
#[derive(ToSchema)]
pub struct AlertEventData {
    pub kind: AlertEventKind,
    pub alert: Alert,
}

#[derive(ToSchema)]
pub struct RuleEventData {
    pub macro_id: String,
    pub plan_id: String,
    pub state: String,
    pub ts: i64,
}

#[derive(ToSchema)]
pub struct HeartbeatEventData {
    pub ts: i64,
    pub latest: u64,
}

/// L'anello non copre più `Last-Event-ID`: il client ha perso eventi e deve rileggere `/state`.
#[derive(ToSchema)]
pub struct ResyncEventData {
    pub last_event_id: u64,
    pub latest: u64,
}
