//! JSON Schema (i `components.schemas` di OpenAPI 3.1) → TypeScript, senza Node. Copre ciò che utoipa produce:
//! `$ref`, `type` (anche come elenco), `properties`/`required`, `additionalProperties`, `items`, `enum`, `const`,
//! `oneOf`/`anyOf`/`allOf`. Il resto diventa `unknown`.

use serde_json::Value;

const HEADER: &str =
    "// Generato da `mpptd openapi --ts` (backend/schema): non modificare a mano.\n\n";

pub fn to_typescript(doc: &Value) -> String {
    let mut out = String::from(HEADER);
    out.push_str("export interface components {\n  schemas: {\n");
    if let Some(schemas) = doc["components"]["schemas"].as_object() {
        for (name, s) in schemas {
            if let Some(d) = s["description"].as_str() {
                out.push_str(&format!(
                    "    /** {} */\n",
                    d.replace("*/", "* /").replace('\n', " ")
                ));
            }
            out.push_str(&format!("    {name}: {};\n", ty(s, 2)));
        }
    }
    out.push_str("  };\n}\n\nexport type Schemas = components[\"schemas\"];\n");
    out
}

fn quote(s: &str) -> String {
    serde_json::to_string(s).expect("stringa")
}

fn lit(v: &Value) -> String {
    match v {
        Value::String(s) => quote(s),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

fn union(parts: Vec<String>, sep: &str) -> String {
    match parts.len() {
        0 => "never".into(),
        1 => parts.into_iter().next().expect("uno"),
        _ => {
            let clash = if sep == " & " { " | " } else { " & " };
            let w = |p: &String| {
                if p.contains(clash) {
                    format!("({p})")
                } else {
                    p.clone()
                }
            };
            parts.iter().map(w).collect::<Vec<_>>().join(sep)
        }
    }
}

fn prim(t: &str, s: &Value, depth: usize) -> String {
    match t {
        "string" => "string".into(),
        "integer" | "number" => "number".into(),
        "boolean" => "boolean".into(),
        "null" => "null".into(),
        "array" => format!(
            "{}[]",
            wrap(&s.get("items").map_or("unknown".into(), |i| ty(i, depth)))
        ),
        "object" => object(s, depth),
        _ => "unknown".into(),
    }
}

fn wrap(t: &str) -> String {
    if t.contains(' ') || t.contains('|') || t.contains('&') {
        format!("({t})")
    } else {
        t.to_owned()
    }
}

fn object(s: &Value, depth: usize) -> String {
    let pad = "  ".repeat(depth + 1);
    let mut lines = vec![];
    if let Some(props) = s["properties"].as_object() {
        let required: Vec<&str> = s["required"]
            .as_array()
            .map_or(vec![], |r| r.iter().filter_map(Value::as_str).collect());
        for (k, v) in props {
            let opt = if required.contains(&k.as_str()) {
                ""
            } else {
                "?"
            };
            let key = if k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !k.starts_with(|c: char| c.is_ascii_digit())
            {
                k.clone()
            } else {
                quote(k)
            };
            lines.push(format!("{pad}{key}{opt}: {};", ty(v, depth + 1)));
        }
    }
    match &s["additionalProperties"] {
        Value::Bool(true) => lines.push(format!("{pad}[key: string]: unknown;")),
        Value::Object(_) => lines.push(format!(
            "{pad}[key: string]: {};",
            ty(&s["additionalProperties"], depth + 1)
        )),
        _ => {}
    }
    if lines.is_empty() {
        return "{ [key: string]: unknown }".into();
    }
    format!("{{\n{}\n{}}}", lines.join("\n"), "  ".repeat(depth))
}

fn ty(s: &Value, depth: usize) -> String {
    if let Some(r) = s["$ref"].as_str() {
        return format!(
            "components[\"schemas\"][{}]",
            quote(r.rsplit('/').next().expect("ref"))
        );
    }
    if let Some(c) = s.get("const") {
        return lit(c);
    }
    if let Some(e) = s["enum"].as_array() {
        return union(e.iter().map(lit).collect(), " | ");
    }
    for (key, sep) in [("oneOf", " | "), ("anyOf", " | "), ("allOf", " & ")] {
        if let Some(v) = s[key].as_array() {
            return union(v.iter().map(|x| ty(x, depth)).collect(), sep);
        }
    }
    match &s["type"] {
        Value::String(t) => prim(t, s, depth),
        Value::Array(ts) => union(
            ts.iter()
                .filter_map(Value::as_str)
                .map(|t| prim(t, s, depth))
                .collect(),
            " | ",
        ),
        _ if s.get("properties").is_some() => object(s, depth),
        _ => "unknown".into(),
    }
}
