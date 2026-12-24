//! Macro in esecuzione (ARCHITETTURA §6 e §8): il piano ha i passi `command`/`write` come ogni altro; qui sta
//! l'ordine con cui si intrecciano ad attese, verifiche e avvisi. Ogni passo sul regolatore passa dalle stesse
//! guardie e dallo stesso `execute` degli altri piani (una volta sola, mai un secondo invio). Un `expect` falso o un
//! passo non `applied` ferma tutto: i passi dopo restano `skipped` nel registro. Le attese non scadono con il piano
//! (vale solo all'avvio): ogni invio ha comunque la sua scadenza sul bus.

use std::time::Duration;

use ampinvt::decode::Realtime;
use jiff::tz::TimeZone;
use serde::Serialize;

use super::execute::{one, Report, Runner, StepState};
use super::plan::Plan;
use super::timed;
use crate::auto::rules::Condition;
use crate::notify::Priority;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Item {
    /// Passo `index` del piano.
    Step {
        index: usize,
    },
    Wait {
        seconds: i64,
    },
    Expect {
        condition: Condition,
    },
    Notify {
        priority: Priority,
        title: String,
        body: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MacroFlow {
    pub id: String,
    pub items: Vec<Item>,
}

/// Dove leggere lo stato e a chi mandare gli avvisi.
pub struct FlowEnv<'a> {
    pub run: &'a Runner<'a>,
    /// Ultima lettura `B3` valida (non vecchia).
    pub realtime: &'a (dyn Fn() -> Option<Realtime> + Sync),
    /// Avviso del passo `notify`: `(priorità, titolo, corpo)`.
    pub notify: &'a (dyn Fn(Priority, &str, &str) + Sync),
    pub tz: &'a TimeZone,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    /// I passi sul regolatore, nell'ordine del piano (anche i saltati).
    pub report: Report,
    /// `applied`, `unverified`, `rejected`, `failed` o `expect_failed`.
    pub state: &'static str,
    /// Una riga per attesa, verifica e avviso, nell'ordine.
    pub notes: Vec<String>,
}

pub async fn run_flow(
    plan: &Plan,
    flow: &MacroFlow,
    env: &FlowEnv<'_>,
    now: impl Fn() -> i64,
) -> Outcome {
    let mut steps = Vec::with_capacity(plan.steps.len());
    let mut notes = vec![];
    let mut stopped = false;
    let mut expect_failed = false;
    for item in &flow.items {
        match item {
            Item::Step { index } => {
                let r = one(plan, *index, stopped, false, env.run, &now).await;
                // Subito: le attese che seguono non devono spostare (né perdere) il ritorno.
                timed::arm_step(env.run.store, plan, &plan.steps[*index], &r, now());
                stopped |= r.state != StepState::Applied;
                steps.push(r);
            }
            _ if stopped => notes.push("non eseguito: la macro si è fermata prima".into()),
            Item::Wait { seconds } => {
                tokio::time::sleep(Duration::from_secs(u64::try_from(*seconds).unwrap_or(0))).await;
                notes.push(format!("atteso {seconds} s"));
            }
            Item::Expect { condition } => {
                let rt = (env.realtime)();
                let ok = condition.holds(rt.as_ref(), now(), env.tz);
                notes.push(match (ok, rt.is_some()) {
                    (true, _) => "expect: vale".into(),
                    (false, true) => "expect: NON vale, macro ferma".into(),
                    (false, false) => "expect: nessuna lettura recente, macro ferma".into(),
                });
                if !ok {
                    stopped = true;
                    expect_failed = true;
                }
            }
            Item::Notify {
                priority,
                title,
                body,
            } => {
                (env.notify)(*priority, title, body);
                notes.push(format!("avviso: {title}"));
            }
        }
    }
    let first_bad = steps
        .iter()
        .map(|s| s.state)
        .find(|s| *s != StepState::Applied);
    // I passi saltati dopo un `expect` falso non sono la causa: lo è l'`expect`.
    let cause = steps
        .iter()
        .map(|s| s.state)
        .find(|s| !matches!(s, StepState::Applied | StepState::Skipped));
    let state = match (cause, expect_failed) {
        (Some(s), _) => s.as_str(),
        (None, true) => "expect_failed",
        (None, false) => "applied",
    };
    Outcome {
        report: Report {
            plan_id: plan.id.clone(),
            state: first_bad.unwrap_or(StepState::Applied),
            steps,
        },
        state,
        notes,
    }
}

#[cfg(test)]
mod tests;
