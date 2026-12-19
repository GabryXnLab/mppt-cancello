//! Profili (ARCHITETTURA §5 e §6): un insieme di valori del registro con un nome. `baseline` è il `B2` letto il
//! 2026-12-08. Applicare un profilo = pianificare le sole scritture che cambiano qualcosa, nell'ordine in cui ogni
//! passo è valido (il piano le controlla una dopo l'altra). Il codice modello e la tensione nominale (`D0 11`,
//! `D0 0A`) non hanno riga nel registro e quindi nessun profilo può contenerli.

use std::collections::BTreeMap;

use ampinvt::decode::{decode_b2, Settings};
use ampinvt::registry::{self, Class, Limits, ValidationError, PARAMS};
use ampinvt::sim::B2_INITIAL;

use super::plan::Ask;
use super::Refusal;
use crate::store::{ProfileRow, Store, StoreError};

pub const BASELINE: &str = "baseline";

pub type Values = BTreeMap<String, i64>;

/// Tutti i parametri scrivibili, come nel `B2` del 2026-12-08.
pub fn baseline() -> Values {
    let s = decode_b2(&B2_INITIAL).expect("B2 del 2026-12-08 valido");
    PARAMS
        .iter()
        .filter_map(|p| Some((p.key.to_owned(), registry::current_value(p.key, &s)?)))
        .collect()
}

/// Crea `baseline` se manca (a ogni avvio: è la sola riga che il servizio non lascia cancellare né cambiare).
pub fn seed(store: &Store) -> Result<bool, StoreError> {
    store.insert_profile_if_absent(&ProfileRow {
        id: BASELINE.into(),
        name: "Baseline (B2 del 2026-12-08)".into(),
        values_json: serde_json::to_string(&baseline()).expect("valori serializzabili"),
        updated_at: 1_796_684_400, // 2026-12-08 00:00 CET (il giorno della lettura documentata)
        updated_by: "sistema".into(),
    })
}

/// Id di un profilo: minuscole, cifre e trattini.
pub fn valid_id(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Chiavi note e valori validi per il protocollo. I limiti che dipendono dalle altre impostazioni (e quelli di
/// configurazione del sito) si controllano quando si pianifica: un profilo può precedere un cambio di limiti.
pub fn validate(values: &Values) -> Result<(), String> {
    if values.is_empty() {
        return Err("il profilo non ha valori".into());
    }
    let reference = decode_b2(&B2_INITIAL).expect("B2 del 2026-12-08 valido");
    for (key, value) in values {
        let Some(p) = registry::lookup(key) else {
            return Err(match key.as_str() {
                "model_code" | "nominal_voltage" => {
                    format!("`{key}` non si scrive mai: un profilo non può contenerlo")
                }
                _ => format!("parametro `{key}` sconosciuto"),
            });
        };
        match p.validate(*value, &reference, &Limits::default()) {
            Ok(_) | Err(ValidationError::OutsideLimits { .. }) => {}
            Err(e) => return Err(format!("{key}: {e}")),
        }
    }
    Ok(())
}

/// Una riga della differenza fra un profilo e lo stato attuale.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub key: String,
    pub current: Option<i64>,
    pub target: i64,
    pub class: Class,
}

/// I soli valori del profilo che oggi sono diversi, in ordine di registro.
pub fn diff(values: &Values, s: &Settings) -> Vec<Change> {
    PARAMS
        .iter()
        .filter_map(|p| {
            let target = *values.get(p.key)?;
            let current = registry::current_value(p.key, s);
            (current != Some(target)).then(|| Change {
                key: p.key.to_owned(),
                current,
                target,
                class: p.class,
            })
        })
        .collect()
}

/// Le scritture del profilo nell'ordine in cui ciascuna è valida dopo le precedenti (p. es. la sovratensione sale
/// prima della carica). Se nessun ordine funziona le righe restano in ordine di registro e il piano dice quale rifiuta.
pub fn asks(values: &Values, s: &Settings, l: &Limits) -> Result<Vec<Ask>, Refusal> {
    let mut pending = diff(values, s);
    if pending.is_empty() {
        return Err(Refusal::new(
            "empty",
            "il profilo coincide con le impostazioni attuali",
        ));
    }
    let mut now = *s;
    let mut out = Vec::with_capacity(pending.len());
    while let Some(i) = pending
        .iter()
        .position(|c| registry::validate(&c.key, c.target, &now, l).is_ok())
    {
        let c = pending.remove(i);
        now = registry::with_value(&c.key, c.target, &now);
        out.push(Ask::Write {
            key: c.key,
            value: c.target,
        });
    }
    out.extend(pending.into_iter().map(|c| Ask::Write {
        key: c.key,
        value: c.target,
    }));
    Ok(out)
}

#[cfg(test)]
mod tests;
