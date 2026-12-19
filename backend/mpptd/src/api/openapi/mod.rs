//! Schema OpenAPI 3.1 dell'API (`mpptd openapi`, `GET /api/v1/openapi.json`). I componenti vengono dai tipi (`ToSchema`);
//! le rotte da una tabella (`routes.rs`) che un test confronta col router. Il resto del documento è JSON costruito qui.
//! `ts` ne ricava `api.d.ts` senza Node.

mod events;
mod routes;
mod schemas;
mod ts;

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};
use utoipa::OpenApi;

use schemas::*;

use crate::api::actions::{ApplyBody, PlanBody};
use crate::auto::macros::Macro;
use crate::auto::rules::Rule;
use crate::auto::script::Script;
use crate::control::guard::LinkPower;
use crate::control::site::{CvRange, SiteChange, SiteValues};

pub use ts::to_typescript;

#[derive(OpenApi)]
#[openapi(components(schemas(
    Problem,
    Health,
    Meta,
    Me,
    State,
    Link,
    Frames,
    SettingsValues,
    SettingsHistory,
    Requested,
    IdentityConfirmed,
    Timed,
    TimedState,
    TimedList,
    History,
    DaysRows,
    EnergyRows,
    HistorySource,
    ApplyState,
    RuleDecision,
    Members,
    MemberBody,
    Tokens,
    TokenBody,
    TokenCreated,
    Alerts,
    NotifyTest,
    UnmappedByte,
    DeviceInfo,
    NotifyChannelPrefs,
    NotifyChannels,
    NotifyChannelPatch,
    NotifyChannelsBody,
    ActionRow,
    Plan,
    PlanBody,
    SiteChange,
    SiteDiff,
    SiteSettings,
    SiteValues,
    CvRange,
    LinkPower,
    ApplyBody,
    RawBody,
    Applied,
    ApplyStarted,
    Actions,
    Profile,
    Profiles,
    ProfileBody,
    EnabledFlag,
    RuleItem,
    Rules,
    Rule,
    MacroItem,
    Macros,
    Macro,
    ScriptItem,
    Scripts,
    Script,
    Runs,
    RuleDryRun,
    MacroDryRun,
    ScriptDryRun,
    Replay,
    ScriptSource,
    ScriptCheck,
    Automation,
    PauseBody,
    SampleEventData,
    LinkEventData,
    SettingsEventData,
    ActionEventData,
    AlertEventKind,
    AlertEventData,
    RuleEventData,
    HeartbeatEventData,
    ResyncEventData
)))]
struct Components;

pub(super) struct Param {
    name: &'static str,
    ty: &'static str,
    desc: &'static str,
}

pub(super) enum Body {
    None,
    Json(&'static str),
    /// Corpo facoltativo (assente = valori di default).
    Optional(&'static str),
    /// Oggetto più `enabled` facoltativo.
    WithEnabled(&'static str),
}

pub(super) enum Out {
    Json(u16, &'static str),
    /// JSON a forma libera.
    Free,
    Text(&'static str),
    Sse,
    NoContent,
}

pub(super) struct Route {
    method: &'static str,
    path: String,
    tag: &'static str,
    /// `None` = senza token; `any` = qualunque chiamante autenticato.
    role: Option<&'static str>,
    summary: &'static str,
    query: Vec<Param>,
    body: Body,
    out: Out,
    /// Altre risposte di successo (stato, schema).
    also: Vec<(u16, &'static str)>,
}

fn schema_ref(name: &str) -> Value {
    json!({"$ref": format!("#/components/schemas/{name}")})
}

fn json_content(schema: Value) -> Value {
    json!({"application/json": {"schema": schema}})
}

fn ok_response(schema: &str) -> Value {
    json!({"description": "Riuscito", "content": json_content(schema_ref(schema))})
}

fn operation(r: &Route) -> Value {
    let mut op = Map::new();
    op.insert("tags".into(), json!([r.tag]));
    op.insert("summary".into(), json!(r.summary));
    let verb = r.method.to_lowercase();
    let flat: String = r
        .path
        .trim_start_matches("/api/v1")
        .split(['/', '.'])
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_matches(['{', '}']).replace('-', "_"))
        .collect::<Vec<_>>()
        .join("_");
    op.insert("operationId".into(), json!(format!("{verb}_{flat}")));
    let mut params = vec![];
    for seg in r.path.split('/').filter(|s| s.starts_with('{')) {
        let name = seg.trim_matches(['{', '}']);
        let ty = if r.path.contains("/tokens/")
            || r.path.contains("/alerts/")
            || r.path.ends_with("/actions/{id}")
        {
            "integer"
        } else {
            "string"
        };
        params.push(json!({"name": name, "in": "path", "required": true, "schema": {"type": ty}}));
    }
    for p in &r.query {
        params.push(json!({"name": p.name, "in": "query", "required": false, "description": p.desc, "schema": {"type": p.ty}}));
    }
    if !params.is_empty() {
        op.insert("parameters".into(), Value::Array(params));
    }
    match &r.body {
        Body::None => {}
        Body::Json(n) => {
            op.insert(
                "requestBody".into(),
                json!({"required": true, "content": json_content(schema_ref(n))}),
            );
        }
        Body::Optional(n) => {
            op.insert(
                "requestBody".into(),
                json!({"required": false, "content": json_content(schema_ref(n))}),
            );
        }
        Body::WithEnabled(n) => {
            let all = json!({"allOf": [schema_ref(n), schema_ref("EnabledFlag")]});
            op.insert(
                "requestBody".into(),
                json!({"required": true, "content": json_content(all)}),
            );
        }
    }
    let mut res = Map::new();
    match &r.out {
        Out::Json(s, n) => {
            res.insert(s.to_string(), ok_response(n));
        }
        Out::Free => {
            res.insert("200".into(), json!({"description": "Riuscito", "content": json_content(json!({"type": "object"}))}));
        }
        Out::Text(ct) => {
            res.insert("200".into(), json!({"description": "Riuscito", "content": {*ct: {"schema": {"type": "string"}}}}));
        }
        Out::Sse => {
            res.insert("200".into(), json!({"description": "Flusso `text/event-stream`: ogni evento ha `id`, `event` e `data` JSON come in `StreamEvent`",
                "content": {"text/event-stream": {"schema": {"type": "string"}}}}));
        }
        Out::NoContent => {
            res.insert(
                "204".into(),
                json!({"description": "Riuscito, nessun contenuto"}),
            );
        }
    }
    for (s, n) in &r.also {
        let v = if n.is_empty() {
            json!({"description": "Riuscito, nessun contenuto"})
        } else {
            ok_response(n)
        };
        res.insert(s.to_string(), v);
    }
    let err = json!({"description": "Errore", "content": {"application/problem+json": {"schema": schema_ref("Problem")}}});
    res.insert("default".into(), err);
    op.insert("responses".into(), Value::Object(res));
    match r.role {
        None => {
            op.insert("security".into(), json!([]));
        }
        Some(role) => {
            op.insert("security".into(), json!([{"bearer": []}]));
            op.insert("x-role".into(), json!(role));
        }
    }
    Value::Object(op)
}

/// Le coppie (metodo, percorso) documentate.
pub fn documented() -> BTreeSet<(String, String)> {
    routes::all()
        .iter()
        .map(|r| (r.method.to_owned(), r.path.clone()))
        .collect()
}

pub fn document() -> Value {
    let mut doc = serde_json::to_value(Components::openapi()).expect("schema serializzabile");
    doc["openapi"] = json!("3.1.0");
    doc["info"] = json!({
        "title": "mpptd",
        "version": env!("CARGO_PKG_VERSION"),
        "description": "API del regolatore MPPT del cancello. Errori `application/problem+json`; ruoli viewer < operator < admin.",
    });
    let mut paths = Map::new();
    let mut tags = BTreeSet::new();
    for r in routes::all() {
        tags.insert(r.tag);
        let item = paths.entry(r.path.clone()).or_insert_with(|| json!({}));
        item[r.method.to_lowercase()] = operation(&r);
    }
    doc["paths"] = Value::Object(paths);
    doc["tags"] = Value::Array(tags.into_iter().map(|t| json!({"name": t})).collect());
    let schemas = doc["components"]["schemas"]
        .as_object_mut()
        .expect("componenti");
    events::add(schemas);
    doc["components"]["securitySchemes"] = json!({"bearer": {
        "type": "http", "scheme": "bearer",
        "description": "Token Hestia (utente) o token macchina `mppt_…`",
    }});
    doc["security"] = json!([{"bearer": []}]);
    doc
}

pub fn document_json() -> String {
    let mut s = serde_json::to_string_pretty(&document()).expect("JSON");
    s.push('\n');
    s
}

/// `mpptd openapi [--ts] [cartella]`: stampa lo schema (o i tipi) o li scrive come `openapi.json` e `api.d.ts`.
pub fn run(args: &[String]) -> i32 {
    let mut args = args.iter();
    match args.next().map(String::as_str) {
        None => print!("{}", document_json()),
        Some("--ts") => print!("{}", to_typescript(&document())),
        Some("--out") => {
            let Some(dir) = args.next() else {
                eprintln!("uso: mpptd openapi [--ts | --out <cartella>]");
                return 64;
            };
            let w = |name: &str, body: String| {
                std::fs::write(std::path::Path::new(dir).join(name), body)
            };
            if let Err(e) = w("openapi.json", document_json())
                .and_then(|()| w("api.d.ts", to_typescript(&document())))
            {
                eprintln!("mpptd openapi: {e}");
                return 1;
            }
        }
        Some(_) => {
            eprintln!("uso: mpptd openapi [--ts | --out <cartella>]");
            return 64;
        }
    }
    0
}

#[cfg(test)]
mod tests;
