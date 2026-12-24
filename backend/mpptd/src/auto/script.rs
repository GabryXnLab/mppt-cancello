//! Script Rhai in sandbox (ARCHITETTURA §8): per ciò che le regole non esprimono. Stessi trigger, condizioni e
//! cooldown delle regole (`decide` sulla vista `as_rule`); allo scatto gira il sorgente con le sole funzioni
//! dell'host `state()`, `settings()`, `history(serie, secondi)`, `notify(…)`, `plan(…)`, `apply(piano)`.
//!
//! Sandbox: `Engine::new_raw` col solo pacchetto standard (nessuna funzione di file, rete o processo esiste),
//! `import` assente (feature `no_module`), `eval` e `sleep` disattivati; tetti di operazioni, tempo (200 ms, `on_progress`),
//! profondità, stringhe, array e mappe. Lo script non agisce durante il giro: `notify` e `apply` si raccolgono e si
//! eseguono dopo, solo se lo script è finito senza errori. `plan` passa da piano, permessi dello script e guardie
//! (come una regola, `Origin::Automation`); `apply` accetta un solo piano per giro e un piano una volta sola, e lo
//! script non ne vede l'esito: non può ritentare. Le richieste parlano solo il registro (`command`/`write`): `DE`,
//! `D0 11`, `D0 0A` non sono rappresentabili.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

use ampinvt::decode::{Realtime, Settings};
use ampinvt::registry::{self, Limits};
use rhai::packages::{Package, StandardPackage};
use rhai::{Array, Dynamic, Engine, EvalAltResult, Map, Scope};
use serde::{Deserialize, Serialize};

use super::act::{checked_plan, done, execute_plan, guard_state, notifier_call, Done, Env};
use super::rules::{Condition, Obs, Permissions, Rule, RuleAction, Series, Trigger};
use crate::control::guard::{self, Origin, Site};
use crate::control::plan::{Ask, Ctx, Plan};
use crate::control::Refusal;
use crate::derive;
use crate::notify::{Notice, Priority};
use crate::poll::SharedStore;

pub const MAX_SOURCE: usize = 16 * 1024;
pub const MAX_TIME: Duration = Duration::from_millis(200);
pub const MAX_OPERATIONS: u64 = 200_000;
pub const MAX_NOTICES: usize = 5;
pub const MAX_LOG: usize = 50;
pub const HISTORY_MAX_S: i64 = 86_400;
pub const HISTORY_MAX_POINTS: usize = 1_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Script {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    #[serde(default)]
    pub cooldown_s: i64,
    /// Senza nulla lo script può solo notificare. Li dà solo un admin.
    #[serde(default)]
    pub permissions: Permissions,
    pub source: String,
}

impl Script {
    /// JSON → script validato (anche il sorgente compila nella sandbox).
    pub fn parse(json: &str) -> Result<Self, String> {
        let s: Self = serde_json::from_str(json).map_err(|e| format!("JSON: {e}"))?;
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.name.len() > 80 {
            return Err("name: al più 80 caratteri".into());
        }
        self.as_rule().validate()?;
        check(&self.source)
    }

    /// La vista «regola» per `decide`: trigger, condizioni, cooldown e permessi; l'azione è lo script.
    pub fn as_rule(&self) -> Rule {
        Rule {
            id: self.id.clone(),
            name: self.name.clone(),
            trigger: self.trigger.clone(),
            conditions: self.conditions.clone(),
            actions: vec![RuleAction::Notify {
                priority: Priority::Default,
                title: "script".into(),
                body: String::new(),
            }],
            cooldown_s: self.cooldown_s,
            permissions: self.permissions,
        }
    }
}

/// Chiave dei giri in `rule_runs`, attore delle azioni e chiave delle notifiche.
pub fn run_key(id: &str) -> String {
    format!("script:{id}")
}

/// Il sorgente compila nella sandbox?
pub fn check(source: &str) -> Result<(), String> {
    if source.trim().is_empty() {
        return Err("source: vuoto".into());
    }
    if source.len() > MAX_SOURCE {
        return Err(format!("source: al più {MAX_SOURCE} byte"));
    }
    sandbox(Instant::now() + MAX_TIME)
        .compile(source)
        .map(drop)
        .map_err(|e| format!("source: {e}"))
}

const NO_SLEEP: &str = "sleep: non disponibile";

fn sandbox(deadline: Instant) -> Engine {
    let mut e = Engine::new_raw();
    e.register_global_module(StandardPackage::new().as_shared_module());
    e.disable_symbol("eval");
    e.set_max_operations(MAX_OPERATIONS);
    e.set_max_call_levels(16);
    e.set_max_expr_depths(64, 32);
    e.set_max_string_size(8 * 1024);
    e.set_max_array_size(2 * HISTORY_MAX_POINTS);
    // Il tetto conta le voci di tutte le mappe di un valore: `history` ne dà due per punto.
    e.set_max_map_size(2 * HISTORY_MAX_POINTS);
    e.set_max_variables(256);
    e.set_max_functions(64);
    e.on_progress(move |_| (Instant::now() >= deadline).then(|| "tempo".into()));
    // `sleep` del pacchetto standard è una sola operazione: terrebbe fermo il thread oltre ogni tetto.
    e.register_fn("sleep", |_: i64| -> HostResult<()> { Err(NO_SLEEP.into()) });
    e.register_fn("sleep", |_: f64| -> HostResult<()> { Err(NO_SLEEP.into()) });
    e
}

/// Ciò che lo script vede: tutto copiato prima del giro (le funzioni dell'host non tengono riferimenti).
pub struct Inputs {
    pub id: String,
    pub permissions: Permissions,
    pub now: i64,
    pub realtime: Option<Realtime>,
    pub sample_ts: Option<i64>,
    pub settings: Option<Settings>,
    pub limits: Limits,
    pub site: Site,
    pub guard: guard::State,
    pub store: SharedStore,
}

impl Inputs {
    pub fn new(s: &Script, env: &Env<'_>, obs: &Obs, now: i64) -> Self {
        Self {
            id: s.id.clone(),
            permissions: s.permissions,
            now,
            realtime: obs.realtime,
            sample_ts: obs.sample_ts,
            settings: env.settings.copied(),
            limits: *env.limits,
            site: *env.site,
            guard: guard_state(env, now),
            store: env.store.clone(),
        }
    }
}

/// Esito di un giro dello script, prima di agire.
#[derive(Debug, Default)]
pub struct Outcome {
    pub notices: Vec<Notice>,
    /// Piani fatti con `plan()` (anche non applicati): per il dry-run.
    pub plans: Vec<Plan>,
    /// Il piano passato ad `apply()`.
    pub apply: Option<Plan>,
    /// Righe di `print`/`debug`.
    pub log: Vec<String>,
    pub error: Option<String>,
    pub elapsed_ms: u64,
}

type HostResult<T> = Result<T, Box<EvalAltResult>>;

fn state_map(rt: &Realtime, ts: Option<i64>) -> Map {
    let mut m = Map::new();
    let mut put = |k: &str, v: Dynamic| {
        m.insert(k.into(), v);
    };
    for s in [
        Series::BattV,
        Series::PvV,
        Series::ChargeA,
        Series::TempBattC,
    ] {
        put(series_name(s), Dynamic::from_float(s.read(rt)));
    }
    put(
        "temp_int_c",
        Dynamic::from_float(f64::from(rt.temp_int_dc) / 10.0),
    );
    put("today_wh", Dynamic::from_int(i64::from(rt.today_wh)));
    put("total_wh", Dynamic::from_int(i64::from(rt.total_wh)));
    put("alarms", Dynamic::from_int(i64::from(rt.alarms.0)));
    put("charge_bits", Dynamic::from_int(i64::from(rt.charge.0)));
    put("output_bits", Dynamic::from_int(i64::from(rt.outputs.0)));
    let phase = serde_json::to_value(derive::phase(rt)).unwrap_or_default();
    put("phase", phase.as_str().unwrap_or("").into());
    put("ts", ts.map_or(Dynamic::UNIT, Dynamic::from_int));
    m
}

fn series_name(s: Series) -> &'static str {
    match s {
        Series::BattV => "batt_v",
        Series::PvV => "pv_v",
        Series::ChargeA => "charge_a",
        Series::TempBattC => "temp_batt_c",
    }
}

fn text(m: &Map, k: &str) -> HostResult<String> {
    m.get(k)
        .and_then(|v| v.clone().into_string().ok())
        .ok_or_else(|| format!("richiesta: `{k}` testo obbligatorio").into())
}

/// Una richiesta dello script: `#{type: "command", key, duration_s?}` o `#{type: "write", key, value}`.
fn ask_of(v: &Dynamic) -> HostResult<Ask> {
    let m = v
        .read_lock::<Map>()
        .ok_or("richiesta: attesa una mappa `#{type: …}`")?;
    let int = |k: &str| {
        m.get(k)
            .map(|v| v.as_int().map_err(|_| format!("`{k}`: intero")))
    };
    match text(&m, "type")?.as_str() {
        "command" => Ok(Ask::Command {
            key: text(&m, "key")?,
            duration_s: int("duration_s").transpose()?,
        }),
        "write" => Ok(Ask::Write {
            key: text(&m, "key")?,
            value: int("value").ok_or("write: `value` obbligatorio")??,
        }),
        t => Err(format!("richiesta `{t}`: gli script chiedono solo `command` e `write`").into()),
    }
}

fn plan_map(p: &Plan) -> Map {
    let mut m = Map::new();
    m.insert("id".into(), p.id.clone().into());
    let class = serde_json::to_value(p.class).unwrap_or_default();
    m.insert("class".into(), class.as_str().unwrap_or("").into());
    let steps: Array = p
        .steps
        .iter()
        .map(|s| {
            let mut x = Map::new();
            x.insert("key".into(), s.key.clone().into());
            x.insert(
                "before".into(),
                s.before.map_or(Dynamic::UNIT, Dynamic::from_int),
            );
            x.insert(
                "after".into(),
                s.after.map_or(Dynamic::UNIT, Dynamic::from_int),
            );
            Dynamic::from_map(x)
        })
        .collect();
    m.insert("steps".into(), Dynamic::from_array(steps));
    let warnings: Array = p.warnings.iter().map(|w| w.clone().into()).collect();
    m.insert("warnings".into(), Dynamic::from_array(warnings));
    m
}

fn describe(e: &EvalAltResult) -> String {
    match e {
        EvalAltResult::ErrorTerminated(..) => {
            format!("fermato: oltre {} ms", MAX_TIME.as_millis())
        }
        EvalAltResult::ErrorTooManyOperations(..) => {
            format!("fermato: oltre {MAX_OPERATIONS} operazioni")
        }
        e => e.to_string(),
    }
}

/// Un giro dello script nella sandbox, senza agire: raccoglie notifiche, piani e l'eventuale `apply`.
pub fn run(source: &str, inp: Inputs) -> Outcome {
    let started = Instant::now();
    let out = Rc::new(RefCell::new(Outcome::default()));
    let plans: Rc<RefCell<HashMap<String, Plan>>> = Rc::default();
    let inp = Rc::new(inp);
    let mut e = sandbox(started + MAX_TIME);

    let o = out.clone();
    e.on_print(move |s| {
        let mut o = o.borrow_mut();
        if o.log.len() < MAX_LOG {
            o.log.push(s.to_owned());
        }
    });
    let o = out.clone();
    e.on_debug(move |s, _, _| {
        let mut o = o.borrow_mut();
        if o.log.len() < MAX_LOG {
            o.log.push(s.to_owned());
        }
    });

    let i = inp.clone();
    e.register_fn("state", move || -> Dynamic {
        i.realtime.as_ref().map_or(Dynamic::UNIT, |rt| {
            Dynamic::from_map(state_map(rt, i.sample_ts))
        })
    });
    let i = inp.clone();
    e.register_fn("settings", move || -> Dynamic {
        i.settings.as_ref().map_or(Dynamic::UNIT, |s| {
            let mut m = Map::new();
            for p in &registry::PARAMS {
                if let Some(v) = registry::current_value(p.key, s) {
                    m.insert(p.key.into(), Dynamic::from_int(v));
                }
            }
            Dynamic::from_map(m)
        })
    });
    let i = inp.clone();
    e.register_fn(
        "history",
        move |series: &str, seconds: i64| -> HostResult<Array> {
            let s: Series = serde_json::from_value(serde_json::Value::String(series.into()))
                .map_err(|_| format!("history: serie `{series}` sconosciuta"))?;
            if !(1..=HISTORY_MAX_S).contains(&seconds) {
                return Err(format!("history: secondi 1..={HISTORY_MAX_S}").into());
            }
            let rows = i
                .store
                .lock()
                .expect("archivio avvelenato")
                .samples_between(i.now - seconds, i.now)
                .map_err(|e| format!("history: {e}"))?;
            let skip = rows.len().saturating_sub(HISTORY_MAX_POINTS);
            Ok(rows
                .iter()
                .skip(skip)
                .map(|r| {
                    let mut m = Map::new();
                    m.insert("t".into(), Dynamic::from_int(r.ts));
                    m.insert("v".into(), Dynamic::from_float(s.read(&r.rt)));
                    Dynamic::from_map(m)
                })
                .collect())
        },
    );

    let notify = {
        let (o, id) = (out.clone(), inp.id.clone());
        move |priority: &str, title: &str, body: &str| -> HostResult<()> {
            let priority: Priority =
                serde_json::from_value(serde_json::Value::String(priority.into()))
                    .map_err(|_| format!("notify: priorità `{priority}` sconosciuta"))?;
            if title.trim().is_empty() {
                return Err("notify: serve un titolo".into());
            }
            let mut o = o.borrow_mut();
            if o.notices.len() >= MAX_NOTICES {
                return Err(format!("notify: al più {MAX_NOTICES} per giro").into());
            }
            o.notices.push(Notice {
                key: run_key(&id),
                priority,
                title: title.to_owned(),
                body: body.to_owned(),
            });
            Ok(())
        }
    };
    let n = notify.clone();
    e.register_fn("notify", move |title: &str| n("default", title, ""));
    let n = notify.clone();
    e.register_fn("notify", move |title: &str, body: &str| {
        n("default", title, body)
    });
    e.register_fn("notify", notify);

    let make_plan = {
        let (o, ps, i) = (out.clone(), plans.clone(), inp.clone());
        move |asks: Vec<Ask>| -> HostResult<Map> {
            let settings = i
                .settings
                .as_ref()
                .ok_or("plan: impostazioni (B2) mai lette")?;
            let actor = run_key(&i.id);
            let ctx = Ctx {
                settings,
                limits: &i.limits,
                actor: &actor,
                now: i.now,
            };
            let p = checked_plan(&asks, &ctx, &i.permissions, &i.guard, &i.site)
                .map_err(|r| format!("plan rifiutato: {r}"))?;
            let m = plan_map(&p);
            o.borrow_mut().plans.push(p.clone());
            ps.borrow_mut().insert(p.id.clone(), p);
            Ok(m)
        }
    };
    let mp = make_plan.clone();
    e.register_fn("plan", move |ask: Map| {
        mp(vec![ask_of(&Dynamic::from_map(ask))?])
    });
    e.register_fn("plan", move |asks: Array| {
        make_plan(asks.iter().map(ask_of).collect::<HostResult<_>>()?)
    });

    let (o, ps) = (out.clone(), plans.clone());
    e.register_fn("apply", move |p: Map| -> HostResult<bool> {
        let id = text(&p, "id")?;
        let mut o = o.borrow_mut();
        if o.apply.is_some() {
            return Err("apply: un solo piano per giro".into());
        }
        let plan = ps
            .borrow_mut()
            .remove(&id)
            .ok_or("apply: piano sconosciuto o già applicato")?;
        o.apply = Some(plan);
        Ok(true)
    });

    let mut scope = Scope::new();
    scope.push_constant("now", inp.now);
    let r = e.run_with_scope(&mut scope, source);
    drop(e);
    let mut o = out.take();
    if let Err(err) = r {
        o.error = Some(describe(&err));
    }
    o.elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    o
}

/// Allo scatto: gira lo script e, se è finito senza errori, invia le notifiche ed esegue (una volta) il piano.
pub async fn act(s: &Script, env: &Env<'_>, obs: &Obs, now: i64) -> Vec<Done> {
    let o = run(&s.source, Inputs::new(s, env, obs, now));
    if let Some(e) = o.error {
        return vec![done("script", false, e)];
    }
    let mut out = vec![];
    for n in o.notices {
        out.push(notifier_call(env, "notify", move |x| x.send(&n)).await);
    }
    if let Some(p) = o.apply {
        let keys: Vec<&str> = p.steps.iter().map(|s| s.key.as_str()).collect();
        let what = format!("apply:{}", keys.join(","));
        let _turn = env.gate.turn().await;
        // Lo script ha controllato il piano prima del turno: si ricontrolla con il registro di adesso.
        let checked = match env.settings {
            Some(settings) => guard::check(
                &p,
                &Origin::Automation,
                &guard_state(env, now),
                env.site,
                settings,
                now,
                false,
            ),
            None => Err(Refusal::new(
                "stale_settings",
                "impostazioni (B2) mai lette",
            )),
        };
        out.push(match checked {
            Ok(()) => execute_plan(&what, &p, env, now).await,
            Err(r) => done(&what, false, format!("rifiutato: {r}")),
        });
    }
    if out.is_empty() {
        out.push(done("script", true, "nessuna azione"));
    }
    out
}

#[cfg(test)]
mod tests;
