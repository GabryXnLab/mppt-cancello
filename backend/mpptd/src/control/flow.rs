//! Macro in esecuzione (ARCHITETTURA §6 e §8): il piano ha i passi `command`/`write` come ogni altro; qui sta
//! l'ordine con cui si intrecciano ad attese, verifiche e avvisi. Ogni passo sul regolatore passa dalle stesse
//! guardie e dallo stesso `execute` degli altri piani (una volta sola, mai un secondo invio). Un `expect` falso o un
//! passo non `applied` ferma tutto: i passi dopo restano `skipped` nel registro. Le attese non scadono con il piano
//! (vale solo all'avvio): ogni invio ha comunque la sua scadenza sul bus.

use std::collections::HashMap;
use std::time::Duration;

use ampinvt::decode::Realtime;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use serde::Serialize;

use super::execute::{one, Report, Runner, StepState};
use super::gate::Gate;
use super::guard::{budgets, State, LOAD_SWITCH_GAP_S};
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
    /// Turno preso a ogni passo sul regolatore.
    pub gate: &'a Gate,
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

/// Gli altri piani possono aver agito fra il controllo d'avvio e questo passo: intervallo del carico (non contando i
/// passi di questa macro, già accettati insieme) e scritture del giorno. Un archivio illeggibile ferma il passo.
fn recheck(plan: &Plan, i: usize, env: &FlowEnv<'_>, now: i64) -> Option<String> {
    let midnight = Timestamp::from_second(now)
        .ok()
        .and_then(|t| t.to_zoned_datetime(env.tz.clone()).start_of_day().ok())
        .map_or(now - 86_400, |z| z.timestamp().as_second());
    let rows = env
        .run
        .store
        .lock()
        .expect("archivio avvelenato")
        .actions_since(midnight.min(now - LOAD_SWITCH_GAP_S));
    let rows = match rows {
        Ok(r) => r,
        Err(e) => return Some(format!("registro non letto: non inviato ({e})")),
    };
    let mut st = State::default();
    for r in rows
        .iter()
        .filter(|r| r.state == "applied" || r.state == "unverified")
    {
        if r.kind == "write" && r.ts >= midnight {
            *st.writes_today.entry(r.code).or_default() += 1;
            st.writes_total_today += 1;
        }
        if r.plan_id != plan.id && (r.key == "load_off" || r.key == "load_on") {
            st.last_load_switch = st.last_load_switch.max(Some(r.ts));
        }
    }
    budgets(&plan.steps[i], &st, now, &mut HashMap::new(), &mut 0)
        .err()
        .map(|r| format!("non inviato: {r}"))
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
                let _turn = env.gate.turn().await;
                let refused = (!stopped)
                    .then(|| recheck(plan, *index, env, now()))
                    .flatten();
                let r = one(plan, *index, stopped, false, refused, env.run, &now).await;
                // Subito: le attese che seguono non devono spostare (né perdere) il ritorno.
                timed::arm_step(env.run.store, &plan.steps[*index], &r, now());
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
