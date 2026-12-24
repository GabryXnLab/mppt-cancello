//! Azioni a tempo (ARCHITETTURA §6.1): `C0 02` e `C0 04` esistono solo con durata; alla scadenza parte il comando
//! opposto con verifica. La riga `timed_actions` sopravvive al riavvio (il giro legge sempre dall'archivio). Se il
//! ritorno non riesce (collegamento giù, nessuna risposta, rilettura diversa) resta `armed`: avviso urgente e nuovo
//! tentativo ogni `RETRY_S`. È l'unica ripetizione voluta: il ritorno (`C0 01`, `C0 03`) rimette lo stato sicuro ed è
//! idempotente; il comando dell'utente non si ripete mai. Per lo stesso motivo il ritorno si arma anche quando la
//! risposta al comando si perde dopo l'invio: il regolatore può averlo eseguito.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use ampinvt::frame::{Action, Request};
use ampinvt::registry;

use super::execute::{execute, verify, Report, Runner, StepReport, StepState};
use super::plan::{Plan, Requires, Step, Verify, PLAN_TTL_S};
use serde_json::{json, Value};

use crate::events::Hub;
use crate::link::bus::BusHandle;
use crate::link::state::Link;
use crate::poll::SharedStore;
use crate::store::{StoreError, TimedRow};

/// Intervallo fra due tentativi di ritorno (e fra due avvisi urgenti).
pub const RETRY_S: i64 = 60;

/// Attore del registro per i ritorni automatici.
pub const ACTOR: &str = "timed";

/// Avviso urgente: il ritorno di un'azione a tempo non è riuscito.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alert {
    pub timed_id: i64,
    pub key: String,
    pub attempts: i64,
    pub detail: String,
}

/// Il comando che annulla un'azione a tempo.
pub fn revert_key(key: &str) -> Option<&'static str> {
    match key {
        "block_charge" => Some("allow_charge"),
        "load_off" => Some("load_on"),
        _ => None,
    }
}

/// Scrive il ritorno di un passo a tempo **prima** dell'invio, così un riavvio a metà non lo perde. `None` per i
/// passi senza ritorno.
pub(super) fn prepare(
    store: &SharedStore,
    plan: &Plan,
    step: &Step,
    now: i64,
) -> Result<Option<i64>, StoreError> {
    let (Some(d), Some(rev)) = (step.duration_s, revert_key(&step.key)) else {
        return Ok(None);
    };
    let row = TimedRow {
        id: 0,
        plan_id: plan.id.clone(),
        actor: plan.actor.clone(),
        key: step.key.clone(),
        revert_key: rev.into(),
        started: now,
        due: now.saturating_add(d),
        state: "sending".into(),
        attempts: 0,
        last_try: None,
        detail: String::new(),
    };
    let st = store.lock().expect("archivio avvelenato");
    st.insert_sending(&row).map(Some)
}

/// Toglie il ritorno preparato per un comando che il regolatore non ha eseguito.
pub(super) fn discard(store: &SharedStore, id: i64) {
    if let Err(e) = store.lock().expect("archivio avvelenato").drop_sending(id) {
        eprintln!("ritorno preparato {id} non tolto: {e}");
    }
}

/// Dopo `execute`: arma il ritorno di ogni passo a tempo. Restituisce gli id di `timed_actions`.
pub fn arm(store: &SharedStore, plan: &Plan, report: &Report, now: i64) -> Vec<i64> {
    plan.steps
        .iter()
        .zip(&report.steps)
        .filter_map(|(s, r)| arm_step(store, s, r, now))
        .collect()
}

/// Conferma il ritorno preparato di un passo a tempo che il regolatore può aver eseguito (`applied`, `unverified`, o
/// `failed` con la risposta persa dopo l'invio). Con l'eco il ritorno sostituisce quelli in attesa per lo stesso
/// comando: vale l'ultima durata chiesta, una scadenza più vecchia non annulla il comando nuovo. Senza eco restano
/// tutti: il comando nuovo può non essere partito, e il ritorno più vicino rimette comunque lo stato sicuro.
pub fn arm_step(store: &SharedStore, step: &Step, report: &StepReport, now: i64) -> Option<i64> {
    let (id, d) = (report.timed_id?, step.duration_s?);
    let echoed = matches!(report.state, StepState::Applied | StepState::Unverified);
    let st = store.lock().expect("archivio avvelenato");
    // Senza eco vale la scadenza scritta prima dell'invio: l'attesa della risposta non allunga lo spegnimento.
    let confirmed = if echoed {
        st.confirm_timed(id, now, now.saturating_add(d))
    } else {
        st.timed(id)
            .and_then(|t| st.confirm_timed(id, t.started, t.due))
    };
    if let Err(e) = confirmed {
        // La riga resta `sending`: la arma il prossimo avvio.
        eprintln!("azione a tempo non armata: {e}");
        return None;
    }
    if !echoed {
        return Some(id);
    }
    let why = format!("sostituita dall'azione a tempo {id}: ritorno non inviato");
    if let Err(e) = st.supersede_timed(&step.key, id, &why) {
        eprintln!("azioni a tempo precedenti non chiuse: {e}");
    }
    Some(id)
}

/// Piano di un solo passo per il ritorno: non passa dalle guardie (rimette lo stato sicuro).
fn revert_plan(t: &TimedRow, now: i64) -> Option<Plan> {
    let c = registry::command(&t.revert_key)?;
    let action = Action::from_code(c.action)?;
    let request = Request::Command(action);
    Some(Plan {
        id: format!("timed-{}-{}", t.id, t.attempts + 1),
        actor: ACTOR.into(),
        created: now,
        expires: now + PLAN_TTL_S,
        settings_hash: String::new(),
        steps: vec![Step {
            key: t.revert_key.clone(),
            request,
            frame: request.encode(),
            class: c.class,
            before: None,
            after: None,
            duration_s: None,
            verify: Verify::Realtime { action },
        }],
        class: c.class,
        requires: Requires::for_class(c.class),
        phrase: None,
        warnings: vec![],
        flow: None,
    })
}

/// Ritorno rifiutato o senza risposta, ma forse non c'è nulla da annullare (il comando non era stato eseguito, o lo
/// stato è già tornato): decide la rilettura, sennò si ritenterebbe per sempre. Se lo stato non è quello sicuro si
/// continua; quanti avvisi escono lo limita `Notifier` (`max_repeats`).
async fn already_restored(
    plan: &Plan,
    step: &StepReport,
    run: &Runner<'_>,
    now: i64,
) -> Option<String> {
    if !matches!(step.state, StepState::Rejected | StepState::Failed) {
        return None;
    }
    let (state, _, check) = verify(&plan.steps[0], run, &|| now).await;
    (state == StepState::Applied).then(|| format!("{}; già a posto: {check}", step.detail))
}

/// Un giro: per ogni azione scaduta (e non ritentata da meno di `RETRY_S`) prova il ritorno. Avvisi per i fallimenti.
pub async fn tick(store: &SharedStore, bus: Option<&BusHandle>, now: i64) -> Vec<Alert> {
    let armed = match store.lock().expect("archivio avvelenato").armed_timed() {
        Ok(v) => v,
        Err(e) => {
            eprintln!("azioni a tempo non lette: {e}");
            return vec![];
        }
    };
    let mut alerts = Vec::new();
    for t in armed {
        if t.due > now || t.last_try.is_some_and(|l| now - l < RETRY_S) {
            continue;
        }
        let (state, detail) = match (bus.filter(|b| !b.is_closed()), revert_plan(&t, now)) {
            (_, None) => ("armed", format!("comando `{}` sconosciuto", t.revert_key)),
            (None, _) => ("armed", "collegamento giù: ritorno non inviato".into()),
            (Some(bus), Some(plan)) => {
                let run = Runner {
                    bus,
                    store,
                    poller: None,
                    origin: ACTOR,
                };
                let rep = execute(&plan, &run, || now).await;
                let s = &rep.steps[0];
                if rep.state == StepState::Applied {
                    ("reverted", s.detail.clone())
                } else if let Some(d) = already_restored(&plan, s, &run, now).await {
                    ("reverted", d)
                } else {
                    ("armed", format!("{}: {}", s.state.as_str(), s.detail))
                }
            }
        };
        if let Err(e) = store
            .lock()
            .expect("archivio avvelenato")
            .note_timed_try(t.id, state, now, &detail)
        {
            eprintln!("azione a tempo {}: esito non salvato: {e}", t.id);
        }
        if state == "armed" {
            alerts.push(Alert {
                timed_id: t.id,
                key: t.key,
                attempts: t.attempts + 1,
                detail,
            });
        }
    }
    alerts
}

/// Stato per la UI (be-77): `armed` in attesa, `returned` riportata indietro, `return_failed` scaduta e almeno un
/// ritorno non riuscito (si ritenta ogni `RETRY_S`).
pub fn api_state(t: &TimedRow) -> &'static str {
    match t.state.as_str() {
        "reverted" => "returned",
        _ if t.attempts > 0 => "return_failed",
        _ => "armed",
    }
}

/// Una riga di `timed_actions` come la vede la UI (`GET /timed`, `timed[]` di `/state`, eventi `action`).
pub fn to_json(t: &TimedRow) -> Value {
    json!({
        "id": t.id,
        "plan_id": t.plan_id,
        "actor": t.actor,
        "key": t.key,
        "revert_key": t.revert_key,
        "started": t.started,
        "due": t.due,
        "state": api_state(t),
        "attempts": t.attempts,
        "last_try": t.last_try,
        "detail": t.detail,
    })
}

fn event(hub: &Hub, t: &TimedRow, now: i64) {
    let class = registry::command(&t.key).map(|c| c.class);
    hub.publish(
        "action",
        &json!({
            "plan_id": t.plan_id,
            "action_id": null,
            "step": 0,
            "actor": t.actor,
            "key": t.key,
            "class": class,
            "state": api_state(t),
            "detail": t.detail,
            "ts": now,
            "timed": to_json(t),
        }),
    );
}

fn armed_map(store: &SharedStore) -> HashMap<i64, TimedRow> {
    store
        .lock()
        .expect("archivio avvelenato")
        .armed_timed()
        .map(|v| v.into_iter().map(|t| (t.id, t)).collect())
        .unwrap_or_default()
}

/// Ciclo del servizio: un giro al secondo sul bus corrente; gli avvisi vanno a `alert` (be-50 li porta sui canali).
/// Ogni cambio di stato (armata da API, macro o automazione; ritorno riuscito o fallito) è un evento `action`.
pub async fn run(link: Arc<Link>, store: SharedStore, hub: Hub, alert: impl Fn(Alert)) {
    let mut known: HashMap<i64, TimedRow> = HashMap::new();
    if let Err(e) = store.lock().expect("archivio avvelenato").recover_sending() {
        eprintln!("azioni a tempo interrotte non recuperate: {e}");
    }
    loop {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        for (id, t) in armed_map(&store) {
            known.entry(id).or_insert_with(|| {
                event(&hub, &t, now);
                t
            });
        }
        for a in tick(&store, link.bus().as_ref(), now).await {
            alert(a);
        }
        let after = armed_map(&store);
        for (id, old) in std::mem::take(&mut known) {
            match after.get(&id) {
                Some(t) if t.attempts != old.attempts => event(&hub, t, now),
                Some(_) => {}
                None => {
                    if let Ok(t) = store.lock().expect("archivio avvelenato").timed(id) {
                        event(&hub, &t, now);
                    }
                }
            }
        }
        known = after;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[cfg(test)]
mod tests;
