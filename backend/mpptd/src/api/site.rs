//! Impostazioni di sito (be-81): `GET /site` e i piani `site` di `POST /actions/plan`. Il controllo dei valori sta in
//! `control::site`; qui il piano (`critical`, nessun passo sul bus), l'apply con le stesse conferme degli altri, la riga
//! in `actions` (kind `site`, una per campo), l'evento `action` e la notifica urgente.

use ampinvt::registry::Class;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::actions::{
    class_str, confirmed, plan_json, problem_code, refuse, ApplyBody, Entry, KEEP_EXPIRED_S,
};
use super::AppState;
use crate::auth::{Principal, Role};
use crate::control::guard::{check_site, Origin};
use crate::control::plan::{new_id, Plan, Requires, PLAN_TTL_S};
use crate::control::site::{Diff, SiteChange};
use crate::control::Refusal;
use crate::notify::{Notice, Priority};
use crate::poll::unix_now;
use crate::store::ActionRow;

/// `GET /site` (viewer): valori in vigore, origine di ognuno e parametri del modulo. Niente di segreto, e chi vede un
/// rifiuto `interlock` deve poterne leggere la causa.
pub async fn get(p: Principal, State(st): State<AppState>) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    Json(st.control.settings().json()).into_response()
}

fn diffs_json(d: &[Diff]) -> Value {
    d.iter()
        .map(
            |d| json!({"field": d.field, "before": d.before, "after": d.after, "source": d.source}),
        )
        .collect()
}

/// Piano `site`: sempre `critical` (admin + frase + accesso recente + aal2), anche per un campo innocuo.
pub(super) fn create(st: &AppState, p: &Principal, change: &SiteChange, now: i64) -> Response {
    if let Err(e) = p.require(Role::Admin) {
        return e.into();
    }
    let proposal = match st.control.settings().propose(change) {
        Ok(x) => x,
        Err(r) => return refuse(&r),
    };
    let id = new_id();
    let requires = Requires::for_class(Class::Critical);
    let plan = Plan {
        phrase: requires.phrase.then(|| format!("applica {}", &id[..6])),
        id,
        actor: p.actor(),
        created: now,
        expires: now + PLAN_TTL_S,
        settings_hash: String::new(),
        steps: vec![],
        class: Class::Critical,
        requires,
        warnings: proposal.warnings.clone(),
        flow: None,
    };
    let mut body = plan_json(&plan);
    body["site"] = diffs_json(&proposal.diffs);
    let mut plans = st.control.plans();
    plans.retain(|_, e| e.plan.expires + KEEP_EXPIRED_S > now);
    plans.insert(
        plan.id.clone(),
        Entry {
            plan,
            used: false,
            site: Some(proposal),
        },
    );
    Json(body).into_response()
}

fn as_number(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_bool().map(i64::from))
}

/// Apply di un piano `site`: validità, conferma e accesso, poi salvataggio nel `kv` e valori in vigore subito.
pub(super) fn apply(st: &AppState, p: &Principal, id: &str, ab: &ApplyBody, now: i64) -> Response {
    let (plan, proposal) = {
        let mut plans = st.control.plans();
        let Some(e) = plans.get_mut(id) else {
            return problem_code(
                axum::http::StatusCode::NOT_FOUND,
                "piano sconosciuto",
                "unknown_plan",
                "nessun piano con questo id (mai creato o dimenticato)",
            );
        };
        let pl = &e.plan;
        let ok = if e.used {
            Err(Refusal::new("used", "piano già applicato: ripianifica"))
        } else if now >= pl.expires {
            Err(Refusal::new("expired", "piano scaduto: ripianifica"))
        } else if p.actor() != pl.actor {
            Err(Refusal::new("actor", "il piano è di un altro utente"))
        } else {
            confirmed(pl, ab)
                .and_then(|()| check_site(pl, &Origin::Api(p), now, st.auth.require_aal2))
        };
        if let Err(r) = ok {
            return refuse(&r);
        }
        let proposal = e.site.clone().expect("piano site");
        let committed = {
            let store = st.store.lock().expect("archivio avvelenato");
            st.control
                .site_settings
                .write()
                .expect("sito avvelenato")
                .commit(&store, &proposal)
        };
        if let Err(r) = committed {
            return refuse(&r);
        }
        e.used = true;
        (e.plan.clone(), proposal)
    };
    if let Some(poller) = st.poller() {
        poller.set_config(st.control.settings().poll());
    }
    let ts = unix_now();
    let mut steps = vec![];
    for (i, d) in proposal.diffs.iter().enumerate() {
        let detail = format!(
            "{}: {} → {} (origine: {})",
            d.field, d.before, d.after, d.source
        );
        let row = ActionRow {
            id: 0,
            ts,
            plan_id: plan.id.clone(),
            step: i as i64,
            actor: plan.actor.clone(),
            origin: "api".into(),
            kind: "site".into(),
            key: d.field.clone(),
            class: class_str(plan.class).into(),
            cmd: 0,
            code: 0,
            tx_hex: String::new(),
            rx_hex: None,
            before: as_number(&d.before),
            after: as_number(&d.after),
            observed: None,
            duration_s: None,
            state: "applied".into(),
            detail: detail.clone(),
        };
        // Il cambio è già in vigore: una riga mancata si dice, non lo annulla.
        let action_id = match st
            .store
            .lock()
            .expect("archivio avvelenato")
            .insert_action(&row)
        {
            Ok(x) => Some(x),
            Err(e) => {
                eprintln!("riga del piano site {} non registrata: {e}", plan.id);
                None
            }
        };
        st.events.publish(
            "action",
            &json!({
                "plan_id": plan.id, "action_id": action_id, "step": i, "actor": plan.actor, "key": d.field,
                "class": class_str(plan.class), "state": "applied", "detail": detail, "ts": ts,
            }),
        );
        steps.push(json!({
            "key": d.field, "state": "applied", "detail": detail, "rx": null, "observed": null,
            "action_id": action_id,
        }));
    }
    let notice = Notice {
        key: format!("action-{}", plan.id),
        priority: Priority::Urgent,
        title: format!("Impostazioni di sito cambiate da {}", plan.actor),
        body: steps
            .iter()
            .filter_map(|s| s["detail"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
    };
    let n = st.notifier.clone();
    tokio::task::spawn_blocking(move || {
        if let Err(e) = n.send(&notice) {
            eprintln!("avviso del piano site non registrato: {e}");
        }
    });
    Json(json!({"plan_id": plan.id, "state": "applied", "steps": steps, "timed": [], "site": diffs_json(&proposal.diffs)}))
        .into_response()
}

#[cfg(test)]
mod tests;
