//! Eventi SSE come componenti dello schema. Sul filo un evento è `id: N`, `event: <nome>`, `data: <JSON>`;
//! qui ognuno è un oggetto `{id, event, data}` e `StreamEvent` li unisce con `event` come discriminante.

use serde_json::{json, Map, Value};

const EVENTS: [(&str, &str, &str); 8] = [
    ("SampleEvent", "sample", "SampleEventData"),
    ("LinkEvent", "link", "LinkEventData"),
    ("SettingsEvent", "settings", "SettingsEventData"),
    ("ActionEvent", "action", "ActionEventData"),
    ("AlertEvent", "alert", "AlertEventData"),
    ("RuleEvent", "rule", "RuleEventData"),
    ("HeartbeatEvent", "heartbeat", "HeartbeatEventData"),
    ("ResyncEvent", "resync", "ResyncEventData"),
];

pub fn add(schemas: &mut Map<String, Value>) {
    let mut variants = vec![];
    for (name, event, data) in EVENTS {
        // `heartbeat` e `resync` non hanno `id`: non entrano nell'anello.
        let has_id = !matches!(event, "heartbeat" | "resync");
        let mut props = json!({
            "event": {"type": "string", "const": event},
            "data": {"$ref": format!("#/components/schemas/{data}")},
        });
        let mut required = vec!["event", "data"];
        if has_id {
            props["id"] = json!({"type": "integer", "format": "int64", "description": "Cresce a ogni evento; ripresa con `Last-Event-ID`"});
            required.insert(0, "id");
        }
        schemas.insert(
            name.into(),
            json!({"type": "object", "properties": props, "required": required}),
        );
        variants.push((event, name));
    }
    schemas.insert(
        "StreamEvent".into(),
        json!({
            "description": "Un evento di `GET /api/v1/stream`. Il discriminante è il nome SSE (`event:`).",
            "oneOf": variants.iter().map(|(_, n)| json!({"$ref": format!("#/components/schemas/{n}")})).collect::<Vec<_>>(),
            "discriminator": {
                "propertyName": "event",
                "mapping": variants.iter().map(|(e, n)| ((*e).to_owned(), json!(format!("#/components/schemas/{n}")))).collect::<Map<_, _>>(),
            },
        }),
    );
}
