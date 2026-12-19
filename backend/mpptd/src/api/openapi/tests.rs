use std::collections::BTreeSet;

use serde_json::Value;

use super::*;

/// Le coppie (metodo, percorso) registrate in `router()`, lette dal sorgente: axum non elenca le rotte.
fn router_routes() -> BTreeSet<(String, String)> {
    let src = include_str!("../mod.rs");
    let body = &src[src.find("pub fn router(").expect("router")..];
    let mut found = BTreeSet::new();
    let mut rest = body;
    while let Some(i) = rest.find(".route(") {
        rest = &rest[i + ".route(".len()..];
        let mut depth = 1;
        let end = rest
            .char_indices()
            .find(|&(_, c)| {
                depth += i32::from(c == '(') - i32::from(c == ')');
                depth == 0
            })
            .expect("parentesi chiusa")
            .0;
        let call = &rest[..end];
        let path = call.split('"').nth(1).expect("percorso").to_owned();
        let handlers = &call[call.find(',').expect("virgola")..];
        for m in ["get", "post", "put", "delete"] {
            let mut h = handlers;
            while let Some(j) = h.find(&format!("{m}(")) {
                let before = h[..j].chars().next_back();
                if !before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                    found.insert((m.to_uppercase(), path.clone()));
                }
                h = &h[j + m.len() + 1..];
            }
        }
    }
    found
}

#[test]
fn rotte_e_schema_coincidono() {
    let router = router_routes();
    let doc = documented();
    assert!(
        router.len() > 60,
        "lettura del router fallita: {} rotte",
        router.len()
    );
    let senza_doc: Vec<_> = router.difference(&doc).collect();
    let senza_rotta: Vec<_> = doc.difference(&router).collect();
    assert!(
        senza_doc.is_empty(),
        "rotte senza documentazione in openapi/routes.rs: {senza_doc:?}"
    );
    assert!(
        senza_rotta.is_empty(),
        "documentate ma non nel router: {senza_rotta:?}"
    );
}

fn refs(v: &Value, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                match (k.as_str(), x) {
                    ("$ref", Value::String(r)) => {
                        out.insert(r.clone());
                    }
                    _ => refs(x, out),
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| refs(x, out)),
        _ => {}
    }
}

#[test]
fn ogni_riferimento_si_risolve() {
    let doc = document();
    assert_eq!(doc["openapi"], "3.1.0");
    let mut all = BTreeSet::new();
    refs(&doc, &mut all);
    assert!(all.len() > 20);
    for r in all {
        let name = r
            .strip_prefix("#/components/schemas/")
            .unwrap_or_else(|| panic!("riferimento {r}"));
        assert!(
            doc["components"]["schemas"].get(name).is_some(),
            "manca il componente {name}"
        );
    }
}

#[test]
fn gli_eventi_sono_componenti() {
    let doc = document();
    let one_of = doc["components"]["schemas"]["StreamEvent"]["oneOf"]
        .as_array()
        .expect("oneOf");
    assert_eq!(one_of.len(), 8);
    assert_eq!(
        doc["components"]["schemas"]["StreamEvent"]["discriminator"]["propertyName"],
        "event"
    );
}

#[test]
fn i_tipi_typescript_hanno_eventi_e_richieste() {
    let ts = to_typescript(&document());
    for s in [
        "export interface components",
        "StreamEvent:",
        "Rule:",
        "\"sample\"",
        "number | null",
    ] {
        assert!(ts.contains(s), "manca `{s}` in:\n{ts}");
    }
}

#[test]
fn la_generazione_e_stabile() {
    assert_eq!(document_json(), document_json());
}
