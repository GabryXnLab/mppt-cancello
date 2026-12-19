//! Macro (ARCHITETTURA §8): comandi personalizzati, sequenze con nome di passi `command`, `write`, `wait`, `expect`,
//! `notify`. Modello JSON validato e traduzione in richieste (`Ask`) più il flusso che le intreccia con attese,
//! verifiche e avvisi. Nessun I/O: il piano lo fa `control::plan`, l'esecuzione `control::flow`. Una macro non può
//! contenere `DE`, `D0 11` né `D0 0A`: i passi `command`/`write` parlano solo il registro, che non li ha.

use ampinvt::registry;
use serde::{Deserialize, Serialize};

use super::rules::Condition;
use crate::control::flow::{Item, MacroFlow};
use crate::control::plan::Ask;
use crate::notify::Priority;

/// Tetto di ogni `wait` e della somma delle attese di una macro.
pub const MAX_WAIT_S: i64 = 600;
/// Tetto delle attese di una macro avviata da una regola: il motore delle regole la aspetta.
pub const RULE_WAIT_S: i64 = 60;
pub const MAX_STEPS: usize = 50;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MacroStep {
    Command {
        key: String,
        #[serde(default)]
        duration_s: Option<i64>,
    },
    Write {
        key: String,
        value: i64,
    },
    /// Pausa di `seconds` (1..=600).
    Wait {
        seconds: i64,
    },
    /// La condizione deve valere sulla lettura più recente; se no la macro si ferma, senza ritentare.
    Expect {
        condition: Condition,
    },
    Notify {
        #[serde(default)]
        priority: Priority,
        title: String,
        #[serde(default)]
        body: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Macro {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub steps: Vec<MacroStep>,
}

/// Id: 1-64 caratteri fra `a-z`, `0-9`, `_`, `-`.
pub fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

impl Macro {
    /// JSON → macro validata.
    pub fn parse(json: &str) -> Result<Self, String> {
        let m: Self = serde_json::from_str(json).map_err(|e| format!("JSON: {e}"))?;
        m.validate()?;
        Ok(m)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err("id: 1-64 caratteri fra a-z, 0-9, `_`, `-`".into());
        }
        if self.name.len() > 80 {
            return Err("name: al più 80 caratteri".into());
        }
        if self.steps.is_empty() || self.steps.len() > MAX_STEPS {
            return Err(format!("steps: da 1 a {MAX_STEPS} passi"));
        }
        let mut device = 0;
        for (i, s) in self.steps.iter().enumerate() {
            let at = |e: &str| format!("passo {}: {e}", i + 1);
            match s {
                MacroStep::Command { key, .. } => {
                    device += 1;
                    if registry::command(key).is_none() {
                        return Err(at(&format!("comando `{key}` sconosciuto")));
                    }
                }
                MacroStep::Write { key, .. } => {
                    device += 1;
                    if registry::lookup(key).is_none() {
                        return Err(at(&match key.as_str() {
                            "model_code" | "nominal_voltage" => {
                                format!("`{key}` non si scrive mai: una macro non può contenerlo")
                            }
                            _ => format!("parametro `{key}` sconosciuto"),
                        }));
                    }
                }
                MacroStep::Wait { seconds } if !(1..=MAX_WAIT_S).contains(seconds) => {
                    return Err(at(&format!("wait: 1..={MAX_WAIT_S} secondi")));
                }
                MacroStep::Expect { condition } => condition.validate().map_err(|e| at(&e))?,
                MacroStep::Notify { title, .. } if title.trim().is_empty() => {
                    return Err(at("notify: serve un titolo"));
                }
                _ => {}
            }
        }
        if device == 0 {
            return Err("serve almeno un passo `command` o `write`".into());
        }
        if self.total_wait_s() > MAX_WAIT_S {
            return Err(format!("la somma delle attese supera {MAX_WAIT_S} secondi"));
        }
        Ok(())
    }

    pub fn total_wait_s(&self) -> i64 {
        self.steps
            .iter()
            .map(|s| match s {
                MacroStep::Wait { seconds } => *seconds,
                _ => 0,
            })
            .sum()
    }

    /// Le richieste al regolatore (nell'ordine dei passi) e il flusso che le intreccia con il resto.
    pub fn flow(&self) -> (Vec<Ask>, MacroFlow) {
        let (mut asks, mut items) = (vec![], vec![]);
        for s in &self.steps {
            match s {
                MacroStep::Command { key, duration_s } => {
                    items.push(Item::Step { index: asks.len() });
                    asks.push(Ask::Command {
                        key: key.clone(),
                        duration_s: *duration_s,
                    });
                }
                MacroStep::Write { key, value } => {
                    items.push(Item::Step { index: asks.len() });
                    asks.push(Ask::Write {
                        key: key.clone(),
                        value: *value,
                    });
                }
                MacroStep::Wait { seconds } => items.push(Item::Wait { seconds: *seconds }),
                MacroStep::Expect { condition } => items.push(Item::Expect {
                    condition: condition.clone(),
                }),
                MacroStep::Notify {
                    priority,
                    title,
                    body,
                } => items.push(Item::Notify {
                    priority: *priority,
                    title: title.clone(),
                    body: body.clone(),
                }),
            }
        }
        (
            asks,
            MacroFlow {
                id: self.id.clone(),
                items,
            },
        )
    }
}

#[cfg(test)]
mod tests;
