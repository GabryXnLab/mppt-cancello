//! Azioni di una decisione (ARCHITETTURA §8): notifiche via `Notifier`; comandi e scritture solo attraverso
//! `control` — piano, permessi della regola, guardie con `Origin::Automation`, esecuzione con l'attore `rule:<id>`,
//! ritorno delle azioni a tempo. Ogni azione parte al più una volta: un fallimento si registra, non si ritenta.

use std::collections::HashMap;
use std::sync::Arc;

use ampinvt::decode::Settings;
use ampinvt::frame::Request;
use ampinvt::registry::Limits;
use jiff::tz::TimeZone;
use jiff::Timestamp;

use super::macros::{Macro, RULE_WAIT_S};
use super::rules::{Decision, Permissions, Rule, RuleAction};
use crate::control::execute::{execute, Runner, StepState};
use crate::control::flow::{run_flow, FlowEnv};
use crate::control::gate::Gate;
use crate::control::guard::{self, Origin, Site, State};
use crate::control::plan::{plan, Ask, Ctx, Plan};
use crate::control::{timed, Refusal};
use crate::link::bus::{BusHandle, LinkState};
use crate::notify::{Notice, Notifier};
use crate::poll::{unix_now, Poller, SharedStore};

/// Chiave `kv` della pausa delle automazioni (secondi unix di fine).
pub const PAUSED_UNTIL: &str = "automation_paused_until";
/// Valore di `PAUSED_UNTIL` per la pausa senza scadenza (be-85).
pub const PAUSE_FOREVER: i64 = i64::MAX;

/// Dove agiscono le regole.
pub struct Env<'a> {
    pub store: &'a SharedStore,
    pub bus: Option<&'a BusHandle>,
    pub poller: Option<&'a Poller>,
    pub notifier: Option<&'a Arc<Notifier>>,
    pub settings: Option<&'a Settings>,
    pub settings_age_s: Option<i64>,
    /// Vedi `guard::State::identity_ok`.
    pub identity_ok: bool,
    pub limits: &'a Limits,
    pub site: &'a Site,
    pub tz: &'a TimeZone,
    /// Turno e macro in corso, gli stessi dell'API.
    pub gate: &'a Arc<Gate>,
}

/// Esito di un'azione.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Done {
    /// `notify`, `command:<key>`, `write:<key>`, `pause`, `macro`, `resolve`.
    pub what: String,
    pub ok: bool,
    pub detail: String,
    /// Righe di `actions` prodotte.
    pub action_ids: Vec<i64>,
}

pub(super) fn done(what: &str, ok: bool, detail: impl Into<String>) -> Done {
    Done {
        what: what.into(),
        ok,
        detail: detail.into(),
        action_ids: vec![],
    }
}

/// I permessi della regola coprono il piano? `notify_only` non può nulla sul regolatore.
pub fn permitted(perm: &Permissions, p: &Plan, s: &Settings) -> Result<(), Refusal> {
    let who = if p.actor.starts_with("script:") {
        "lo script"
    } else {
        "la regola"
    };
    for step in &p.steps {
        match step.request {
            Request::Command(_) if !perm.may_command => {
                return Err(Refusal::new(
                    "permission",
                    format!("{}: {who} non ha `may_command`", step.key),
                ))
            }
            Request::Write(_) if !perm.may_write => {
                return Err(Refusal::new(
                    "permission",
                    format!("{}: {who} non ha `may_write`", step.key),
                ))
            }
            Request::Command(_) | Request::Write(_) => {}
            _ => {
                return Err(Refusal::new(
                    "permission",
                    format!("{}: le regole inviano solo comandi e scritture", step.key),
                ))
            }
        }
        if guard::touches_load(step, s) && !perm.may_touch_load {
            return Err(Refusal::new(
                "permission",
                format!(
                    "{}: può togliere il carico e {who} non ha `may_touch_load`",
                    step.key
                ),
            ));
        }
    }
    Ok(())
}

/// Stato delle guardie dai fatti: collegamento, età di `B2`, registro delle azioni dalla mezzanotte locale, pausa.
pub fn guard_state(env: &Env, now: i64) -> State {
    let midnight = Timestamp::from_second(now)
        .ok()
        .and_then(|t| t.to_zoned_datetime(env.tz.clone()).start_of_day().ok())
        .map_or(now - 86_400, |z| z.timestamp().as_second());
    let st = env.store.lock().expect("archivio avvelenato");
    let rows = st.actions_since(midnight).unwrap_or_else(|e| {
        eprintln!("registro delle azioni non letto: {e}");
        vec![]
    });
    let paused = st
        .kv_get(PAUSED_UNTIL)
        .ok()
        .flatten()
        .and_then(|v| v.parse::<i64>().ok())
        .is_some_and(|u| u > now);
    drop(st);
    let effective = |r: &&crate::store::ActionRow| r.state == "applied" || r.state == "unverified";
    let mut writes_today: HashMap<u8, u32> = HashMap::new();
    for r in rows.iter().filter(effective).filter(|r| r.kind == "write") {
        *writes_today.entry(r.code).or_default() += 1;
    }
    let mut plans: Vec<&str> = rows
        .iter()
        .filter(|r| r.origin == "automation")
        .map(|r| r.plan_id.as_str())
        .collect();
    plans.sort_unstable();
    plans.dedup();
    State {
        link_online: env
            .bus
            .is_some_and(|b| !b.is_closed() && b.state() == LinkState::Online),
        settings_age_s: env.settings_age_s,
        identity_ok: env.identity_ok,
        writes_total_today: writes_today.values().sum(),
        writes_today,
        automation_today: plans.len() as u32,
        last_load_switch: rows
            .iter()
            .filter(effective)
            .filter(|r| r.key == "load_off" || r.key == "load_on")
            .map(|r| r.ts)
            .max(),
        automation_paused: paused,
    }
}

/// Esegue ciò che la decisione chiede: tutte le azioni allo scatto, il rientro della notifica al rientro.
pub async fn act(rule: &Rule, decision: Decision, env: &Env<'_>, now: i64) -> Vec<Done> {
    match decision {
        Decision::Fire => {
            let mut out = Vec::with_capacity(rule.actions.len());
            for a in &rule.actions {
                out.push(one(rule, a, env, now).await);
            }
            out
        }
        Decision::Resolve
            if rule
                .actions
                .iter()
                .any(|a| matches!(a, RuleAction::Notify { .. })) =>
        {
            let key = rule.notice_key();
            vec![notifier_call(env, "resolve", move |n| n.resolve(&key)).await]
        }
        _ => vec![],
    }
}

pub(super) async fn notifier_call(
    env: &Env<'_>,
    what: &str,
    f: impl FnOnce(&Notifier) -> Result<crate::notify::Outcome, String> + Send + 'static,
) -> Done {
    let Some(n) = env.notifier.cloned() else {
        return done(what, false, "nessun notificatore");
    };
    match tokio::task::spawn_blocking(move || f(&n)).await {
        Ok(Ok(o)) => done(what, true, format!("{o:?}")),
        Ok(Err(e)) => done(what, false, e),
        Err(e) => done(what, false, format!("notifica interrotta: {e}")),
    }
}

async fn one(rule: &Rule, a: &RuleAction, env: &Env<'_>, now: i64) -> Done {
    match a {
        RuleAction::Notify {
            priority,
            title,
            body,
        } => {
            let notice = Notice {
                key: rule.notice_key(),
                priority: *priority,
                title: title.clone(),
                body: body.clone(),
            };
            notifier_call(env, "notify", move |n| n.send(&notice)).await
        }
        RuleAction::Pause { duration_s } => {
            let store = env.store.lock().expect("archivio avvelenato");
            // Mai più corta di quella in corso (anche senza scadenza, messa da un admin).
            let until = store
                .kv_get(PAUSED_UNTIL)
                .ok()
                .flatten()
                .and_then(|v| v.parse::<i64>().ok())
                .map_or(now + duration_s, |u| u.max(now + duration_s));
            let r = store.kv_set(PAUSED_UNTIL, &until.to_string());
            drop(store);
            match r {
                Ok(()) => done(
                    "pause",
                    true,
                    format!("automazioni in pausa fino a {until}"),
                ),
                Err(e) => done("pause", false, e.to_string()),
            }
        }
        RuleAction::Macro { name } => run_macro(rule, name, env, now).await,
        RuleAction::Command { key, duration_s } => {
            let ask = Ask::Command {
                key: key.clone(),
                duration_s: *duration_s,
            };
            apply(rule, &format!("command:{key}"), ask, env, now).await
        }
        RuleAction::Write { key, value } => {
            let ask = Ask::Write {
                key: key.clone(),
                value: *value,
            };
            apply(rule, &format!("write:{key}"), ask, env, now).await
        }
    }
}

/// Piano → permessi dell'automazione → guardie, tutto prima di toccare il bus.
pub(super) fn checked_plan(
    asks: &[Ask],
    ctx: &Ctx,
    perm: &Permissions,
    st: &State,
    site: &Site,
) -> Result<Plan, Refusal> {
    let p = plan(asks, ctx)?;
    permitted(perm, &p, ctx.settings)?;
    guard::check(
        &p,
        &Origin::Automation,
        st,
        site,
        ctx.settings,
        ctx.now,
        false,
    )?;
    Ok(p)
}

fn prepare(rule: &Rule, asks: &[Ask], env: &Env<'_>, now: i64) -> Result<Plan, Refusal> {
    let Some(settings) = env.settings else {
        return Err(Refusal::new(
            "stale_settings",
            "impostazioni (B2) mai lette",
        ));
    };
    let actor = format!("rule:{}", rule.id);
    let ctx = Ctx {
        settings,
        limits: env.limits,
        actor: &actor,
        now,
    };
    checked_plan(
        asks,
        &ctx,
        &rule.permissions,
        &guard_state(env, now),
        env.site,
    )
}

fn runner<'a>(env: &Env<'a>, bus: &'a BusHandle) -> Runner<'a> {
    Runner {
        bus,
        store: env.store,
        poller: env.poller,
        origin: "automation",
    }
}

/// Prepara → esegue (una volta) → arma il ritorno dei comandi a tempo.
async fn apply(rule: &Rule, what: &str, ask: Ask, env: &Env<'_>, now: i64) -> Done {
    let refused = |r: Refusal| done(what, false, format!("rifiutato: {r}"));
    // Controllo ed esecuzione nello stesso turno: le guardie vedono ciò che gli altri hanno già fatto.
    let _turn = env.gate.turn().await;
    match prepare(rule, &[ask], env, now) {
        Ok(p) => execute_plan(what, &p, env, now).await,
        Err(r) => refused(r),
    }
}

/// Esegue (una volta) un piano già controllato e arma il ritorno dei comandi a tempo. Chi chiama tiene il turno.
pub(super) async fn execute_plan(what: &str, p: &Plan, env: &Env<'_>, now: i64) -> Done {
    let Some(bus) = env.bus else {
        let r = Refusal::new("link", "collegamento con l'Elfin non online");
        return done(what, false, format!("rifiutato: {r}"));
    };
    let rep = execute(p, &runner(env, bus), || now).await;
    timed::arm(env.store, p, &rep, now);
    Done {
        what: what.into(),
        ok: rep.state == StepState::Applied,
        detail: rep
            .steps
            .iter()
            .map(|s| format!("{} {}: {}", s.key, s.state.as_str(), s.detail))
            .collect::<Vec<_>>()
            .join("; "),
        action_ids: rep.steps.iter().map(|s| s.action_id).collect(),
    }
}

/// Avvia la macro `name` come un piano unico con i permessi della regola. Il motore delle regole la aspetta: per
/// questo le attese sono al più `RULE_WAIT_S`.
async fn run_macro(rule: &Rule, name: &str, env: &Env<'_>, now: i64) -> Done {
    let what = format!("macro:{name}");
    let refused = |d: String| done(&what, false, format!("rifiutato: {d}"));
    let row = env
        .store
        .lock()
        .expect("archivio avvelenato")
        .macro_row(name);
    let m = match row {
        Ok(Some(r)) if r.enabled => match Macro::parse(&r.json) {
            Ok(m) => m,
            Err(e) => return refused(format!("macro non valida: {e}")),
        },
        Ok(Some(_)) => return refused("la macro è spenta".into()),
        Ok(None) => return refused("macro inesistente".into()),
        Err(e) => return refused(e.to_string()),
    };
    if m.total_wait_s() > RULE_WAIT_S {
        return refused(format!(
            "le attese superano {RULE_WAIT_S} s: da una regola non si avvia"
        ));
    }
    let Some(_running) = env.gate.begin_macro(name) else {
        return refused("la macro è già in corso".into());
    };
    let (asks, flow) = m.flow();
    let mut p = match prepare(rule, &asks, env, now) {
        Ok(p) => p,
        Err(r) => return refused(r.to_string()),
    };
    let Some(bus) = env.bus else {
        return refused("collegamento con l'Elfin non online".into());
    };
    p.flow = Some(flow.clone());
    let run = runner(env, bus);
    let realtime = || {
        env.poller
            .map(|p| p.snapshot(unix_now()))
            .filter(|s| !s.stale)
            .and_then(|s| s.realtime)
    };
    let notify = |priority, title: &str, body: &str| {
        let Some(n) = env.notifier.cloned() else {
            return;
        };
        let notice = Notice {
            key: format!("macro:{name}:{}:{title}", p.id),
            priority,
            title: title.to_owned(),
            body: body.to_owned(),
        };
        tokio::task::spawn_blocking(move || {
            if let Err(e) = n.send(&notice) {
                eprintln!("avviso della macro non registrato: {e}");
            }
        });
    };
    let out = run_flow(
        &p,
        &flow,
        &FlowEnv {
            run: &run,
            realtime: &realtime,
            notify: &notify,
            tz: env.tz,
            gate: env.gate,
        },
        unix_now,
    )
    .await;
    Done {
        what,
        ok: out.state == "applied",
        detail: out
            .report
            .steps
            .iter()
            .map(|s| format!("{} {}: {}", s.key, s.state.as_str(), s.detail))
            .chain(out.notes)
            .collect::<Vec<_>>()
            .join("; "),
        action_ids: out.report.steps.iter().map(|s| s.action_id).collect(),
    }
}

#[cfg(test)]
mod tests;
