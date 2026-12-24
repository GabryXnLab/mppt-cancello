//! Ciclo delle regole: le carica dall'archivio, le valuta a ogni campione nuovo, a ogni minuto e a ogni evento,
//! esegue le azioni (`act`) e scrive la storia dei giri (`rule_runs`) per ogni esito diverso da «niente». Gli script
//! accesi (`script`) hanno gli stessi trigger e giri con chiave `script:<id>`.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use jiff::tz::TimeZone;
use tokio::sync::broadcast::error::TryRecvError;

use super::act::{act, Done, Env};
use super::rules::{decide, Decision, Obs, Rule, RuleState};
use super::script::{self, Script};
use crate::control::gate::Gate;
use crate::control::site::SiteSettings;
use crate::link::state::{Link, LinkEvent};
use crate::notify::Notifier;
use crate::poll::{unix_now, Poller, SharedStore};
use crate::store::RunRow;

#[derive(Default)]
pub struct Engine {
    rules: Vec<Rule>,
    states: HashMap<String, RuleState>,
    /// Script accesi con la loro vista «regola» per `decide`.
    scripts: Vec<(Script, Rule)>,
    script_states: HashMap<String, RuleState>,
}

impl Engine {
    /// Rilegge le regole accese (le non valide si saltano con un messaggio); lo stato delle regole rimaste resta.
    pub fn reload(&mut self, store: &SharedStore) {
        let rows = match store.lock().expect("archivio avvelenato").rules() {
            Ok(r) => r,
            Err(e) => return eprintln!("regole non lette: {e}"),
        };
        self.rules = rows
            .into_iter()
            .filter(|r| r.enabled)
            .filter_map(|r| {
                Rule::parse(&r.json)
                    .map_err(|e| eprintln!("regola {}: {e}", r.id))
                    .ok()
            })
            .collect();
        self.states
            .retain(|id, _| self.rules.iter().any(|r| &r.id == id));
        let rows = match store.lock().expect("archivio avvelenato").scripts() {
            Ok(r) => r,
            Err(e) => return eprintln!("script non letti: {e}"),
        };
        self.scripts = rows
            .into_iter()
            .filter(|r| r.enabled)
            .filter_map(|r| {
                Script::parse(&r.json)
                    .map_err(|e| eprintln!("script {}: {e}", r.id))
                    .ok()
            })
            .map(|s| {
                let r = s.as_rule();
                (s, r)
            })
            .collect();
        self.script_states
            .retain(|id, _| self.scripts.iter().any(|(s, _)| &s.id == id));
    }

    /// Un giro su tutte le regole; restituisce le righe scritte in `rule_runs`.
    pub async fn round(
        &mut self,
        obs: &Obs,
        events: &[String],
        env: &Env<'_>,
        now: i64,
    ) -> Vec<RunRow> {
        let open = open_episodes(env, events);
        let mut runs = vec![];
        for rule in &self.rules {
            let st = self.states.entry(rule.id.clone()).or_default();
            let is_open = open.contains(&rule.notice_key());
            let (d, next) = decide(rule, obs, st, now, env.tz, events, is_open);
            *st = next;
            if d == Decision::Nothing {
                continue;
            }
            let done = act(rule, d, env, now).await;
            runs.push(record(env, now, rule.id.clone(), d, &done));
        }
        for (script, rule) in &self.scripts {
            let st = self.script_states.entry(script.id.clone()).or_default();
            let key = script::run_key(&script.id);
            let (d, next) = decide(rule, obs, st, now, env.tz, events, open.contains(&key));
            *st = next;
            let done = match d {
                Decision::Nothing => continue,
                Decision::Fire => script::act(script, env, obs, now).await,
                Decision::Resolve => {
                    let k = key.clone();
                    vec![super::act::notifier_call(env, "resolve", move |n| n.resolve(&k)).await]
                }
                Decision::Held => vec![],
            };
            runs.push(record(env, now, key, d, &done));
        }
        runs
    }
}

/// Chiavi delle notifiche con un episodio aperto, lette una volta per giro e solo se serve: al ritorno del
/// collegamento, l'unico caso in cui `decide` le guarda. Un errore dell'archivio si scrive e vale «nessuna»:
/// il rientro si rifà al ritorno successivo, nessun giro spurio.
fn open_episodes(env: &Env<'_>, events: &[String]) -> HashSet<String> {
    if !events.iter().any(|e| e == LinkEvent::Connected.name()) {
        return HashSet::new();
    }
    match env.store.lock().expect("archivio avvelenato").open_alerts() {
        Ok(rows) => rows.into_iter().map(|a| a.key).collect(),
        Err(e) => {
            eprintln!("episodi aperti non letti: {e}");
            HashSet::new()
        }
    }
}

/// Scrive in `rule_runs` un giro con esito diverso da «niente».
fn record(env: &Env<'_>, now: i64, key: String, d: Decision, done: &[Done]) -> RunRow {
    let mut row = RunRow {
        id: 0,
        ts: now,
        rule_id: key,
        decision: d.as_str().into(),
        detail: done
            .iter()
            .map(|x| {
                format!(
                    "{} {}: {}",
                    x.what,
                    if x.ok { "ok" } else { "ko" },
                    x.detail
                )
            })
            .collect::<Vec<_>>()
            .join(" | "),
        action_ids: done.iter().flat_map(|x| x.action_ids.clone()).collect(),
    };
    match env
        .store
        .lock()
        .expect("archivio avvelenato")
        .insert_rule_run(&row)
    {
        Ok(id) => row.id = id,
        Err(e) => eprintln!("giro di {} non salvato: {e}", row.rule_id),
    }
    row
}

/// Ciclo del servizio: un controllo al secondo; si valuta con un campione nuovo, un minuto nuovo o eventi.
pub async fn run(
    link: Arc<Link>,
    poller: Arc<Mutex<Option<Poller>>>,
    store: SharedStore,
    notifier: Option<Arc<Notifier>>,
    tz: TimeZone,
    site_settings: Arc<RwLock<SiteSettings>>,
    gate: Arc<Gate>,
) {
    let mut engine = Engine::default();
    let mut rx = link.subscribe();
    let (mut last_min, mut last_sample, mut last_action) = (None, None, 0i64);
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let now = unix_now();
        let mut events = vec![];
        loop {
            match rx.try_recv() {
                Ok(e) => events.push(e.name().to_owned()),
                Err(TryRecvError::Lagged(_)) => {}
                Err(_) => break,
            }
        }
        let new_actions = store
            .lock()
            .expect("archivio avvelenato")
            .actions_since(now - 120)
            .unwrap_or_default();
        let seen = last_action;
        for a in new_actions.iter().filter(|a| a.id > seen) {
            events.push(format!("action.{}", a.state));
            last_action = a.id;
        }
        let p = poller.lock().expect("stato avvelenato").clone();
        let snap = p.as_ref().map(|p| p.snapshot(now));
        let sample_ts = snap
            .as_ref()
            .and_then(|s| s.age_s.map(|a| now - a))
            .or(last_sample);
        let minute = now.div_euclid(60);
        if sample_ts == last_sample && Some(minute) == last_min && events.is_empty() {
            continue;
        }
        if Some(minute) != last_min {
            engine.reload(&store);
            if let Some(n) = notifier.clone() {
                let st = store.clone();
                let _ = tokio::task::spawn_blocking(move || super::pause::tick(&st, &n, now)).await;
            }
        }
        (last_sample, last_min) = (sample_ts, Some(minute));
        let obs = Obs {
            realtime: snap.as_ref().filter(|s| !s.stale).and_then(|s| s.realtime),
            sample_ts,
        };
        let bus = link.bus();
        // Valori in vigore a ogni giro: un piano `site` (be-81) li cambia a runtime.
        let (site, limits) = {
            let s = site_settings.read().expect("sito avvelenato");
            (s.site(), s.limits())
        };
        let env = Env {
            store: &store,
            bus: bus.as_ref(),
            poller: p.as_ref(),
            notifier: notifier.as_ref(),
            settings: snap.as_ref().and_then(|s| s.settings.as_ref()),
            settings_age_s: snap.as_ref().and_then(|s| s.settings_age_s),
            identity_ok: link.identity_ok(),
            limits: &limits,
            site: &site,
            tz: &tz,
            gate: &gate,
        };
        engine.round(&obs, &events, &env, now).await;
    }
}
