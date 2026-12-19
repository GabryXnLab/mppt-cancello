//! Le risposte vere di `mpptd serve --demo` (porta effimera, mai 2502) validate contro `openapi.json` (be-86): per ogni
//! rotta GET senza flusso e per le risposte delle scritture di esempio, tipi, campi obbligatori e campi non documentati.
//! Il validatore è minimo (`type`, `required`, `properties`, `items`, `enum`, `const`, `oneOf`, `allOf`, `$ref`,
//! `additionalProperties`, `minimum`): nessun crate di JSON Schema nelle dipendenze.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const BIN: &str = env!("CARGO_BIN_EXE_mpptd");
const ADMIN: &str = "mppt_demo-admin-solo-dimostrazione";

struct Kill(Child);

impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// ---- validatore ----

fn resolve<'a>(doc: &'a Value, s: &'a Value) -> &'a Value {
    match s.get("$ref").and_then(Value::as_str) {
        Some(r) => &doc["components"]["schemas"][r.rsplit('/').next().unwrap()],
        None => s,
    }
}

fn type_ok(t: &str, v: &Value) -> bool {
    match t {
        "null" => v.is_null(),
        "boolean" => v.is_boolean(),
        "string" => v.is_string(),
        "integer" => v.is_i64() || v.is_u64(),
        "number" => v.is_number(),
        "array" => v.is_array(),
        "object" => v.is_object(),
        _ => true,
    }
}

fn check(doc: &Value, schema: &Value, v: &Value, at: &str, errs: &mut Vec<String>) {
    let s = resolve(doc, schema);
    if let Some(alts) = s.get("oneOf").and_then(Value::as_array) {
        let mut all = vec![];
        for a in alts {
            let mut e = vec![];
            check(doc, a, v, at, &mut e);
            if e.is_empty() {
                return;
            }
            all.push(e.join("; "));
        }
        errs.push(format!(
            "{at}: nessuna alternativa di oneOf vale ({})",
            all.join(" | ")
        ));
        return;
    }
    for a in s
        .get("allOf")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        check(doc, a, v, at, errs);
    }
    if let Some(c) = s.get("const") {
        if c != v {
            errs.push(format!("{at}: atteso {c}, trovato {v}"));
        }
    }
    if let Some(e) = s.get("enum").and_then(Value::as_array) {
        if !e.contains(v) {
            errs.push(format!("{at}: {v} fuori dall'enum {e:?}"));
        }
    }
    let types: Vec<&str> = match s.get("type") {
        Some(Value::String(t)) => vec![t.as_str()],
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    };
    if !types.is_empty() && !types.iter().any(|t| type_ok(t, v)) {
        errs.push(format!("{at}: tipo {types:?}, trovato {v}"));
        return;
    }
    if let (Some(m), Some(n)) = (s.get("minimum").and_then(Value::as_f64), v.as_f64()) {
        if n < m {
            errs.push(format!("{at}: {n} sotto il minimo {m}"));
        }
    }
    if let (Some(items), Some(a)) = (s.get("items"), v.as_array()) {
        for (i, x) in a.iter().enumerate() {
            check(doc, items, x, &format!("{at}[{i}]"), errs);
        }
    }
    if let Some(o) = v.as_object() {
        for r in s
            .get("required")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let k = r.as_str().unwrap();
            if !o.contains_key(k) {
                errs.push(format!("{at}: manca `{k}`"));
            }
        }
        let props = s.get("properties").and_then(Value::as_object);
        let extra = s.get("additionalProperties");
        for (k, x) in o {
            match (props.and_then(|p| p.get(k)), extra) {
                (Some(p), _) => check(doc, p, x, &format!("{at}.{k}"), errs),
                (None, Some(Value::Object(e))) => check(
                    doc,
                    &Value::Object(e.clone()),
                    x,
                    &format!("{at}.{k}"),
                    errs,
                ),
                (None, Some(Value::Bool(true))) => {}
                (None, _) if props.is_some() => {
                    errs.push(format!("{at}: campo non documentato `{k}`"))
                }
                (None, _) => {}
            }
        }
    }
}

// ---- client ----

struct Api {
    base: String,
    doc: Value,
    errs: Vec<String>,
    seen: usize,
}

impl Api {
    /// Chiama e, se la rotta e lo stato sono documentati con un corpo JSON, valida la risposta.
    fn call(
        &mut self,
        method: &str,
        template: &str,
        path: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let url = format!("{}{path}", self.base);
        let auth = format!("Bearer {ADMIN}");
        let b = body.map(|v| v.to_string()).unwrap_or_default();
        let res = match method {
            "GET" => agent.get(&url).header("Authorization", &auth).call(),
            "DELETE" => agent.delete(&url).header("Authorization", &auth).call(),
            "POST" => agent
                .post(&url)
                .header("Authorization", &auth)
                .send(b.as_str()),
            "PUT" => agent
                .put(&url)
                .header("Authorization", &auth)
                .send(b.as_str()),
            _ => unreachable!(),
        }
        .unwrap();
        let status = res.status().as_u16();
        let text = res.into_body().read_to_string().unwrap();
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let key = status.to_string();
        let op = &self.doc["paths"][template][method.to_lowercase()];
        if let Some(s) = op["responses"][&key]["content"]["application/json"].get("schema") {
            let mut e = vec![];
            check(&self.doc, s, &v, "$", &mut e);
            self.seen += 1;
            self.errs.extend(
                e.into_iter()
                    .map(|e| format!("{method} {template} ({status}) {e}")),
            );
        } else if (200..300).contains(&status) && status != 204 && !v.is_null() {
            self.errs.push(format!(
                "{method} {template}: {status} senza schema documentato"
            ));
        }
        (status, v)
    }
}

fn start(dir: &std::path::Path) -> (Kill, String) {
    assert!(std::env::var_os("MPPT_REGISTER").is_none());
    let db = dir.join("demo.sqlite");
    let mut child = Command::new(BIN)
        .args([
            "serve",
            "--demo",
            "--http",
            "127.0.0.1:0",
            "--db",
            db.to_str().unwrap(),
        ])
        .env_remove("MPPT_CODE")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let kill = Kill(child);
    let mut first = String::new();
    out.read_line(&mut first).unwrap();
    let http = first
        .split_whitespace()
        .find_map(|w| w.strip_prefix("http="))
        .unwrap_or_else(|| panic!("http= in {first}"))
        .to_owned();
    // Il resto dello stdout si scarta per non bloccare il processo.
    std::thread::spawn(move || for _ in out.lines() {});
    (kill, format!("http://{http}"))
}

#[test]
fn le_risposte_vere_rispettano_openapi() {
    let dir = std::env::temp_dir().join(format!("mpptd-openapi-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (_server, base) = start(&dir);
    let mut api = Api {
        base,
        doc: Value::Null,
        errs: vec![],
        seen: 0,
    };
    let (_, doc) = api.call("GET", "/api/v1/openapi.json", "/api/v1/openapi.json", None);
    api.doc = doc;
    let t0 = Instant::now();
    loop {
        let (_, st) = api.call("GET", "/api/v1/state", "/api/v1/state", None);
        let (_, set) = api.call("GET", "/api/v1/settings", "/api/v1/settings", None);
        if st["sample"].is_object() && set["values"].is_object() {
            break;
        }
        assert!(
            t0.elapsed() < Duration::from_secs(30),
            "il simulatore non parte"
        );
        std::thread::sleep(Duration::from_millis(500));
    }
    api.errs.clear();
    api.seen = 0;
    let a = "/api/v1";
    let post = |api: &mut Api, t: &str, p: &str, b: Option<Value>| {
        api.call("POST", &format!("{a}{t}"), &format!("{a}{p}"), b)
    };

    // Dati di esempio: regola, macro, script, piani applicati, accessi, pausa.
    let rule = json!({"id": "r1", "trigger": {"type": "threshold", "series": "batt_v", "op": ">", "value": 1},
        "actions": [{"type": "notify", "title": "alta"}]});
    post(&mut api, "/rules", "/rules", Some(rule));
    post(&mut api, "/rules/{id}/enable", "/rules/r1/enable", None);
    post(&mut api, "/rules/{id}/dry-run", "/rules/r1/dry-run", None);
    post(
        &mut api,
        "/rules/{id}/replay",
        "/rules/r1/replay?from=0&to=4000000000",
        None,
    );
    let script = json!({"id": "s1", "trigger": {"type": "threshold", "series": "batt_v", "op": ">", "value": 1},
        "source": "notify(\"avviso\", \"corpo\");"});
    post(&mut api, "/scripts", "/scripts", Some(script));
    post(
        &mut api,
        "/scripts/{id}/dry-run",
        "/scripts/s1/dry-run",
        None,
    );
    post(
        &mut api,
        "/scripts/check",
        "/scripts/check",
        Some(json!({"source": "let x = 1;"})),
    );
    let flow = json!({"id": "m1", "steps": [{"type": "command", "key": "backlight"}, {"type": "wait", "seconds": 1}]});
    post(&mut api, "/macros", "/macros", Some(flow));
    post(&mut api, "/macros/{id}/dry-run", "/macros/m1/dry-run", None);
    let (_, plan) = post(&mut api, "/macros/{id}/plan", "/macros/m1/plan", None);
    if let Some(id) = plan["id"].as_str() {
        post(
            &mut api,
            "/actions/{plan}/apply",
            &format!("/actions/{id}/apply"),
            Some(json!({"confirm": true})),
        );
    }
    std::thread::sleep(Duration::from_secs(4));
    let (_, plan) = post(
        &mut api,
        "/actions/plan",
        "/actions/plan",
        Some(json!({"steps": [{"type": "command", "key": "backlight"}]})),
    );
    if let Some(id) = plan["id"].as_str() {
        post(
            &mut api,
            "/actions/{plan}/apply",
            &format!("/actions/{id}/apply"),
            Some(json!({"confirm": true})),
        );
    }
    let (_, set) = api.call("GET", "/api/v1/settings", "/api/v1/settings", None);
    let cur = set["values"]["delay_on_s"].as_i64().unwrap_or(1);
    let (_, plan) = post(
        &mut api,
        "/actions/plan",
        "/actions/plan",
        Some(json!({"steps": [{"type": "write", "key": "delay_on", "value": cur + 1}]})),
    );
    if let Some(id) = plan["id"].as_str() {
        post(
            &mut api,
            "/actions/{plan}/apply",
            &format!("/actions/{id}/apply"),
            Some(json!({"confirm": true})),
        );
    }
    let (_, plan) = post(
        &mut api,
        "/actions/plan",
        "/actions/plan",
        Some(json!({"steps": [{"type": "clock"}]})),
    );
    if let Some(id) = plan["id"].as_str() {
        post(
            &mut api,
            "/actions/{plan}/apply",
            &format!("/actions/{id}/apply"),
            Some(json!({"confirm": true})),
        );
    }
    api.call(
        "PUT",
        "/api/v1/members",
        "/api/v1/members",
        Some(json!({"sub": "x", "role": "viewer", "label": "x"})),
    );
    api.call(
        "PUT",
        "/api/v1/members",
        "/api/v1/members",
        Some(json!({"sub": "x", "role": null})),
    );
    post(
        &mut api,
        "/tokens",
        "/tokens",
        Some(json!({"name": "t", "role": "viewer"})),
    );
    post(
        &mut api,
        "/automation/pause",
        "/automation/pause",
        Some(json!({"duration_s": 60})),
    );
    post(&mut api, "/automation/resume", "/automation/resume", None);
    post(
        &mut api,
        "/automation/pause",
        "/automation/pause",
        Some(json!({"duration_s": null})),
    );
    post(&mut api, "/automation/resume", "/automation/resume", None);
    post(&mut api, "/notify/test", "/notify/test", None);
    post(
        &mut api,
        "/profiles/{id}/plan",
        "/profiles/baseline/plan",
        None,
    );
    std::thread::sleep(Duration::from_secs(2));

    // Ogni GET con risposta JSON; gli `{id}` si riempiono con ciò che abbiamo creato o con il primo elemento.
    let paths: Vec<String> = api.doc["paths"]
        .as_object()
        .unwrap()
        .iter()
        .filter(|(p, o)| {
            o.get("get").is_some()
                && !p.ends_with("export.csv")
                && !p.ends_with("/stream")
                && *p != "/metrics"
                && *p != "/api/v1/openapi.json"
        })
        .map(|(p, _)| p.clone())
        .collect();
    let (_, acts) = api.call("GET", "/api/v1/actions", "/api/v1/actions", None);
    let first_action = acts["items"][0]["id"].as_i64().unwrap_or(1);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    for t in paths {
        let q = if t.ends_with("/history") {
            format!("?from={}&to={now}", now - 3600)
        } else {
            String::new()
        };
        let p = t
            .replace("/actions/{id}", &format!("/actions/{first_action}"))
            .replace("/rules/{id}", "/rules/r1")
            .replace("/scripts/{id}", "/scripts/s1")
            .replace("/macros/{id}", "/macros/m1")
            .replace("/profiles/{id}", "/profiles/baseline");
        let (s, _) = api.call("GET", &t, &format!("{p}{q}"), None);
        assert_eq!(s, 200, "GET {p}");
    }
    // Storico a passi diversi: `step` e `source` cambiano.
    for step in ["raw", "1m", "1h"] {
        api.call(
            "GET",
            "/api/v1/history",
            &format!("/api/v1/history?from={}&to={now}&step={step}", now - 3600),
            None,
        );
    }
    assert!(api.seen > 40, "poche risposte validate: {}", api.seen);
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        api.errs.is_empty(),
        "scarti fra risposte e openapi.json:\n{}",
        api.errs.join("\n")
    );
}
