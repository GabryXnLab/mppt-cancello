//! Esecuzione, verifica e registro (ARCHITETTURA §6 punti 3-5).
//!
//! Un passo per volta sul bus con priorità `Control`; esito dal frame (eco = accettato, `EE` = `rejected`, niente =
//! `failed`); rilettura `B2` dopo un `D0`, `B3` dopo un `C0`, nessuna dopo `DF`. Il piano si ferma al primo passo non
//! `applied`. **Mai un secondo invio**: il bus non ritenta e qui ogni passo parte al più una volta; la rilettura è una
//! lettura, non un nuovo invio del comando. Ogni passo, anche quelli saltati, lascia una riga in `actions`.

use std::time::Duration;

use ampinvt::decode::{decode_b2, decode_b3};
use ampinvt::frame::{Action, ErrorReason, ReadKind, Request, Response};
use ampinvt::registry::{self, Class};

use super::plan::{Plan, Step, Verify};
use super::timed;
use crate::link::bus::{BusError, BusHandle, Direction, Priority};
use crate::poll::{Poller, SharedStore};
use crate::store::ActionRow;

/// Scadenza sul bus di ogni invio e di ogni rilettura.
pub const STEP_VALID_FOR: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepState {
    /// Accettato e riletto uguale (o non rileggibile per natura: `DF`, retroilluminazione, cicalino).
    Applied,
    /// Eco, ma rilettura diversa o mancata.
    Unverified,
    /// `EE` dal regolatore.
    Rejected,
    /// Nessuna risposta, collegamento chiuso, risposta inattesa o piano scaduto prima dell'invio.
    Failed,
    /// Non inviato: un passo precedente non è `applied`.
    Skipped,
}

impl StepState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::Unverified => "unverified",
            Self::Rejected => "rejected",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepReport {
    pub key: String,
    pub state: StepState,
    pub rx: Option<Vec<u8>>,
    pub observed: Option<i64>,
    pub detail: String,
    /// Riga di `actions`.
    pub action_id: i64,
    /// Ritorno a tempo scritto prima dell'invio, da confermare con `timed::arm`.
    pub timed_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub plan_id: String,
    /// `applied` se tutti i passi lo sono, altrimenti lo stato del primo che non lo è.
    pub state: StepState,
    pub steps: Vec<StepReport>,
}

/// Dove eseguire: bus, archivio, poller (avvisato dopo una scrittura) e chi ha chiesto.
pub struct Runner<'a> {
    pub bus: &'a BusHandle,
    pub store: &'a SharedStore,
    pub poller: Option<&'a Poller>,
    /// `api` o `automation`.
    pub origin: &'a str,
}

/// Esito di un singolo invio, prima della rilettura.
struct Sent {
    state: StepState,
    rx: Option<Vec<u8>>,
    observed: Option<i64>,
    detail: String,
    /// Il regolatore può aver eseguito: vero anche quando la risposta si è persa dopo l'invio.
    may_have_run: bool,
}

/// Esegue il piano (già controllato da `guard` e da `Plan::still_valid`). `now` dà i secondi unix a ogni passo.
pub async fn execute(plan: &Plan, run: &Runner<'_>, now: impl Fn() -> i64) -> Report {
    let mut steps = Vec::with_capacity(plan.steps.len());
    let mut stopped = false;
    for i in 0..plan.steps.len() {
        let r = one(plan, i, stopped, true, None, run, &now).await;
        stopped |= r.state != StepState::Applied;
        steps.push(r);
    }
    let state = steps
        .iter()
        .map(|s| s.state)
        .find(|s| *s != StepState::Applied)
        .unwrap_or(StepState::Applied);
    Report {
        plan_id: plan.id.clone(),
        state,
        steps,
    }
}

/// Un passo del piano: inviato, saltato (`stopped`: uno precedente non è `applied`), scaduto (`check_expiry`) o
/// rifiutato all'ultimo momento (`refused`, col motivo); in ogni caso con la sua riga nel registro. Le macro, che attendono, non controllano la scadenza del piano.
pub(super) async fn one(
    plan: &Plan,
    i: usize,
    stopped: bool,
    check_expiry: bool,
    refused: Option<String>,
    run: &Runner<'_>,
    now: &impl Fn() -> i64,
) -> StepReport {
    let step = &plan.steps[i];
    let mut timed_id = None;
    let sent = if stopped {
        Sent {
            state: StepState::Skipped,
            rx: None,
            observed: None,
            detail: "non inviato: il piano si è fermato a un passo precedente".into(),
            may_have_run: false,
        }
    } else if check_expiry && now() >= plan.expires {
        Sent {
            state: StepState::Failed,
            rx: None,
            observed: None,
            detail: "piano scaduto: non inviato".into(),
            may_have_run: false,
        }
    } else if let Some(detail) = refused {
        Sent {
            state: StepState::Failed,
            rx: None,
            observed: None,
            detail,
            may_have_run: false,
        }
    } else {
        // Il ritorno si scrive prima di inviare: se non si può, il comando non parte.
        match timed::prepare(run.store, plan, step, now()) {
            Ok(id) => {
                timed_id = id;
                run_step(step, run, now).await
            }
            Err(e) => Sent {
                state: StepState::Failed,
                rx: None,
                observed: None,
                detail: format!("ritorno a tempo non salvato: non inviato ({e})"),
                may_have_run: false,
            },
        }
    };
    // Con l'esito sconosciuto il ritorno resta: perderlo può lasciare il carico spento, farlo di troppo è innocuo.
    if !sent.may_have_run {
        if let Some(id) = timed_id.take() {
            timed::discard(run.store, id);
        }
    }
    let action_id = record(plan, i, step, &sent, run, now());
    StepReport {
        key: step.key.clone(),
        state: sent.state,
        rx: sent.rx,
        observed: sent.observed,
        detail: sent.detail,
        action_id,
        timed_id,
    }
}

async fn run_step(step: &Step, run: &Runner<'_>, now: &impl Fn() -> i64) -> Sent {
    let res = run
        .bus
        .request(step.request, Priority::Control, STEP_VALID_FOR)
        .await;
    let rx = rx_after(run.bus, &step.frame);
    let fail = |detail: String, rx: Option<Vec<u8>>, may_have_run: bool| Sent {
        state: StepState::Failed,
        rx,
        observed: None,
        detail,
        may_have_run,
    };
    let echo = match res {
        Err(BusError::Expired) => return fail("scaduto sul bus: non inviato".into(), rx, false),
        Err(BusError::Timeout) => {
            return fail(
                "nessuna risposta: esito sconosciuto, non si ritenta".into(),
                rx,
                true,
            )
        }
        Err(BusError::Closed) => return fail("collegamento chiuso".into(), rx, true),
        Ok(Response::Error { reason, .. }) => {
            return Sent {
                state: StepState::Rejected,
                rx,
                observed: None,
                detail: format!("rifiutato dal regolatore: {}", reason_text(reason)),
                may_have_run: false,
            }
        }
        Ok(Response::Echo(e)) => e,
        Ok(Response::Read(..)) if matches!(step.request, Request::Raw(_)) => {
            return Sent {
                state: StepState::Applied,
                rx,
                observed: None,
                detail: "frame grezzo: risposta di lettura".into(),
                may_have_run: true,
            }
        }
        Ok(Response::Read(..)) => return fail("risposta inattesa (lettura)".into(), rx, true),
    };
    let mut detail = if echo == step.frame {
        String::new()
    } else {
        "eco diversa dal frame inviato; ".into()
    };
    let (state, observed, check) = verify(step, run, now).await;
    detail.push_str(&check);
    Sent {
        state,
        rx,
        observed,
        detail,
        may_have_run: true,
    }
}

/// Rilettura dopo l'eco: `(stato, valore riletto, spiegazione)`.
pub(super) async fn verify(
    step: &Step,
    run: &Runner<'_>,
    now: &impl Fn() -> i64,
) -> (StepState, Option<i64>, String) {
    let unverified = |d: String| (StepState::Unverified, None, d);
    match step.verify {
        Verify::None => (
            StepState::Applied,
            None,
            "eco ricevuta; non rileggibile".into(),
        ),
        Verify::Settings { expect, .. } => {
            let frame = match read(run.bus, ReadKind::B2).await {
                Ok(f) => f,
                Err(d) => return unverified(d),
            };
            let Ok(s) = decode_b2(&frame) else {
                return unverified("rilettura B2 non decodificabile".into());
            };
            let decoded = serde_json::to_string(&s).expect("impostazioni serializzabili");
            let saved = run
                .store
                .lock()
                .expect("archivio avvelenato")
                .save_settings_snapshot(now(), "post_write", &frame, &decoded);
            if let Err(e) = saved {
                eprintln!("istantanea dopo la scrittura non salvata: {e}");
            }
            if let Some(p) = run.poller {
                p.note_write();
            }
            match registry::current_value(&step.key, &s) {
                Some(v) if v == expect => (StepState::Applied, Some(v), "riletto uguale".into()),
                v => (
                    StepState::Unverified,
                    v,
                    format!("riletto {v:?}, atteso {expect}"),
                ),
            }
        }
        Verify::Realtime { action } => {
            let Some((what, want)) = expected_bit(action) else {
                return (
                    StepState::Applied,
                    None,
                    "eco ricevuta; nessun bit da rileggere".into(),
                );
            };
            let frame = match read(run.bus, ReadKind::B3).await {
                Ok(f) => f,
                Err(d) => return unverified(d),
            };
            let Ok(rt) = decode_b3(&frame) else {
                return unverified("rilettura B3 non decodificabile".into());
            };
            let got = match action {
                Action::AllowCharge | Action::BlockCharge => rt.charge.blocked_remotely(),
                _ => rt.outputs.dc_output_on(),
            };
            let v = Some(i64::from(got));
            if got == want {
                (StepState::Applied, v, format!("{what}: riletto {got}"))
            } else {
                (
                    StepState::Unverified,
                    v,
                    format!("{what}: riletto {got}, atteso {want}"),
                )
            }
        }
    }
}

/// Bit di `B3` atteso dopo il comando: `(nome, valore)`; `None` per i comandi senza effetto leggibile.
fn expected_bit(a: Action) -> Option<(&'static str, bool)> {
    Some(match a {
        Action::AllowCharge => ("carica bloccata (bit 6)", false),
        Action::BlockCharge => ("carica bloccata (bit 6)", true),
        Action::LoadOff => ("uscita DC accesa", false),
        Action::LoadOnAfterOff => ("uscita DC accesa", true),
        Action::SilenceBuzzer | Action::Backlight => return None,
    })
}

async fn read(bus: &BusHandle, kind: ReadKind) -> Result<Vec<u8>, String> {
    match bus
        .request(Request::Read(kind), Priority::Control, STEP_VALID_FOR)
        .await
    {
        Ok(Response::Read(k, f)) if k == kind => Ok(f),
        Ok(_) => Err(format!("rilettura {kind:?}: risposta inattesa")),
        Err(e) => Err(format!("rilettura {kind:?} mancata: {e:?}")),
    }
}

/// Primo frame ricevuto dopo l'ultimo invio di `tx` (una richiesta in volo per volta: è la sua risposta).
fn rx_after(bus: &BusHandle, tx: &[u8; 8]) -> Option<Vec<u8>> {
    let ring = bus.frames();
    let at = ring
        .iter()
        .rposition(|f| f.dir == Direction::Tx && f.bytes == tx)?;
    ring[at + 1..]
        .iter()
        .find(|f| f.dir == Direction::Rx)
        .filter(|f| !f.bytes.is_empty())
        .map(|f| f.bytes.clone())
}

fn reason_text(r: ErrorReason) -> String {
    match r {
        ErrorReason::State => "lo stato attuale non lo consente (EE 01)".into(),
        ErrorReason::UnknownParam => "parametro non riconosciuto (EE 02)".into(),
        ErrorReason::OutOfRange => "dato fuori limite (EE 03)".into(),
        ErrorReason::Other(c) => format!("motivo {c:02X}"),
    }
}

fn hex(b: &[u8]) -> String {
    b.iter()
        .map(|x| format!("{x:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn kind(r: &Request) -> &'static str {
    match r {
        Request::Read(_) => "read",
        Request::Command(_) => "command",
        Request::Write(_) => "write",
        Request::SetClock(_) => "clock",
        Request::Raw(_) => "raw",
    }
}

fn class_str(c: Class) -> &'static str {
    match c {
        Class::Safe => "safe",
        Class::Caution => "caution",
        Class::Danger => "danger",
        Class::Critical => "critical",
    }
}

fn record(plan: &Plan, i: usize, step: &Step, sent: &Sent, run: &Runner<'_>, ts: i64) -> i64 {
    let row = ActionRow {
        id: 0,
        ts,
        plan_id: plan.id.clone(),
        step: i as i64,
        actor: plan.actor.clone(),
        origin: run.origin.to_owned(),
        kind: kind(&step.request).into(),
        key: step.key.clone(),
        class: class_str(step.class).into(),
        cmd: step.frame[1],
        code: step.frame[2],
        tx_hex: hex(&step.frame),
        rx_hex: sent.rx.as_deref().map(hex),
        before: step.before,
        after: step.after,
        observed: sent.observed,
        duration_s: step.duration_s,
        state: sent.state.as_str().into(),
        detail: sent.detail.clone(),
    };
    match run
        .store
        .lock()
        .expect("archivio avvelenato")
        .insert_action(&row)
    {
        Ok(id) => id,
        Err(e) => {
            eprintln!("riga del registro delle azioni non salvata: {e}");
            0
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
