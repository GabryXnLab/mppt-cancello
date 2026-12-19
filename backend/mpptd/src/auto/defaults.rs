//! Regole predefinite (ARCHITETTURA §8): accese, di sola notifica, create una volta alla prima apertura dell'archivio.
//!
//! Non esprimibili con i trigger attuali, quindi mancanti: **deriva dell'orologio** (serve confrontare l'orologio del
//! regolatore con quello del server: manca un trigger e una serie) e **nessun float da N giorni** (serve la data
//! dell'ultima fase float, oggi solo nei riepiloghi `days`). Servono due trigger nuovi (`clock_drift`, `no_float`).

use serde_json::{json, Value};

use super::rules::Rule;
use crate::link::state::LinkEvent;
use crate::store::{Store, StoreError};

/// Segno in `kv`: dopo il primo giro una regola cancellata dall'utente non rinasce.
const SEEDED: &str = "default_rules_v1";

const ALARMS: [(u8, &str, &str); 8] = [
    (0, "batteria non riconosciuta", "high"),
    (1, "stacco per bassa tensione", "urgent"),
    (2, "guasto alla ventola", "high"),
    (3, "sovratemperatura", "urgent"),
    (4, "cortocircuito o sovracorrente in uscita", "urgent"),
    (5, "guasto al sensore interno", "high"),
    (6, "guasto al sensore interno", "high"),
    (7, "guasto al sensore esterno", "default"),
];

fn notify(priority: &str, title: &str, body: &str) -> Value {
    json!([{"type": "notify", "priority": priority, "title": title, "body": body}])
}

pub fn default_rules() -> Vec<Rule> {
    let mut v = vec![
        json!({"id": "batteria-bassa", "name": "Batteria bassa",
            "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 12.0, "reset": 12.4, "for_s": 600},
            "actions": notify("high", "Batteria bassa", "Sotto 12,0 V da 10 minuti."), "cooldown_s": 3600}),
        json!({"id": "batteria-critica", "name": "Batteria critica",
            "trigger": {"type": "threshold", "series": "batt_v", "op": "<", "value": 11.6, "reset": 12.0, "for_s": 120},
            "actions": notify("urgent", "Batteria critica", "Sotto 11,6 V: il cancello rischia di fermarsi."),
            "cooldown_s": 1800}),
        json!({"id": "collegamento-perso", "name": "Collegamento perso",
            "trigger": {"type": "event", "name": LinkEvent::Disconnected.name()},
            "actions": notify("high", "Collegamento perso", "L'Elfin si è disconnesso."), "cooldown_s": 900}),
        json!({"id": "regolatore-muto", "name": "Regolatore muto",
            "trigger": {"type": "no_data", "for_s": 600},
            "actions": notify("high", "Regolatore muto", "Nessuna lettura da 10 minuti.")}),
        json!({"id": "impostazioni-tastierino", "name": "Impostazioni cambiate dal tastierino",
            "trigger": {"type": "event", "name": "settings.external"},
            "actions": notify("default", "Impostazioni cambiate", "Il regolatore ha impostazioni diverse dall'ultima lettura."),
            "cooldown_s": 300}),
    ];
    for (bit, what, prio) in ALARMS {
        v.push(json!({"id": format!("allarme-bit{bit}"), "name": format!("Allarme: {what}"),
            "trigger": {"type": "bit", "byte": "alarms", "bit": bit, "set": true, "for_s": 60},
            "actions": notify(prio, &format!("Allarme del regolatore: {what}"), ""), "cooldown_s": 3600}));
    }
    v.into_iter()
        .map(|j| Rule::parse(&j.to_string()).expect("regola predefinita valida"))
        .collect()
}

/// Crea le predefinite mancanti, una volta sola per archivio. Restituisce quante ne ha create.
pub fn seed(store: &Store) -> Result<usize, StoreError> {
    if store.kv_get(SEEDED)?.is_some() {
        return Ok(0);
    }
    let mut n = 0;
    for r in default_rules() {
        let json = serde_json::to_string(&r).expect("regola serializzabile");
        n += usize::from(store.insert_rule_if_absent(&r.id, &json, true)?);
    }
    store.kv_set(SEEDED, "1")?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auto::rules::Permissions;

    #[test]
    fn defaults_are_valid_notify_only_and_seed_once() {
        let rules = default_rules();
        assert_eq!(rules.len(), 13);
        assert!(rules
            .iter()
            .all(|r| r.permissions == Permissions::default()));
        let s = Store::open_in_memory().unwrap();
        assert_eq!(seed(&s).unwrap(), 13);
        assert!(s.rules().unwrap().iter().all(|r| r.enabled));
        s.delete_rule("collegamento-perso").unwrap();
        assert_eq!(seed(&s).unwrap(), 0);
        assert_eq!(s.rules().unwrap().len(), 12);
    }
}
