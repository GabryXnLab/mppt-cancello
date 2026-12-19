//! Prove senza effetti di una regola (ARCHITETTURA §8): `dry_run` sullo stato attuale e `replay` sullo storico.
//! Usano `decide` com'è, senza `act`: nessuna notifica, nessun comando.

use ampinvt::decode::Realtime;
use jiff::tz::TimeZone;
use serde::Serialize;

use super::rules::{conditions_hold, decide, Decision, Obs, Rule, RuleState, Trigger};
use crate::store::Sample;

#[derive(Debug, Serialize)]
pub struct DryRun {
    pub decision: &'static str,
    pub conditions_hold: bool,
    /// Perché non c'è altro da dire (trigger a impulso, letture mancanti).
    pub note: Option<&'static str>,
}

/// La regola sullo stato attuale, come se la condizione valesse già da sempre (la permanenza `for_s` non si aspetta).
pub fn dry_run(rule: &Rule, obs: &Obs, now: i64, tz: &TimeZone) -> DryRun {
    let st = RuleState {
        pending_since: Some(i64::MIN / 2),
        ..RuleState::default()
    };
    let (d, _) = decide(rule, obs, &st, now, tz, &[], false);
    let note = match &rule.trigger {
        Trigger::Phase { .. } | Trigger::Event { .. } => {
            Some("trigger a impulso: scatta al cambio o all'evento, non da fermo")
        }
        _ if obs.realtime.is_none() && !matches!(rule.trigger, Trigger::NoData { .. }) => {
            Some("nessuna lettura valida adesso")
        }
        _ => None,
    };
    DryRun {
        decision: d.as_str(),
        conditions_hold: conditions_hold(rule, obs, now, tz),
        note,
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Hit {
    pub ts: i64,
    pub decision: &'static str,
}

const MAX_HITS: usize = 1000;

/// Rigioca la regola sui campioni (ordinati) fino a `to`. Gli eventi non stanno nello storico: rifiutati.
pub fn replay(rule: &Rule, samples: &[Sample], to: i64, tz: &TimeZone) -> Result<Vec<Hit>, String> {
    if matches!(rule.trigger, Trigger::Event { .. }) {
        return Err(
            "i trigger a evento non si rigiocano: lo storico non conserva gli eventi".into(),
        );
    }
    let mut st = RuleState::default();
    let mut hits = vec![];
    let mut step = |t: i64, rt: Option<Realtime>, last: Option<i64>| {
        let obs = Obs {
            realtime: rt,
            sample_ts: last,
        };
        let (d, next) = decide(rule, &obs, &st, t, tz, &[], false);
        st = next;
        if d != Decision::Nothing && hits.len() < MAX_HITS {
            hits.push(Hit {
                ts: t,
                decision: d.as_str(),
            });
        }
    };
    // Istanti fra due campioni in cui qualcosa può accadere senza dati: il silenzio che matura, i minuti del cron.
    let gap_steps = |from: i64, until: i64| -> Vec<i64> {
        let mut v = vec![];
        match &rule.trigger {
            Trigger::NoData { for_s } if from + for_s < until => v.push(from + for_s),
            Trigger::Cron { .. } => {
                let mut m = (from.div_euclid(60) + 1) * 60;
                while m < until {
                    v.push(m);
                    m += 60;
                }
            }
            _ => {}
        }
        v
    };
    let mut last: Option<&Sample> = None;
    for s in samples {
        if let Some(p) = last {
            for t in gap_steps(p.ts, s.ts) {
                step(t, (t - p.ts <= 120).then_some(p.rt), Some(p.ts));
            }
        }
        step(s.ts, Some(s.rt), Some(s.ts));
        last = Some(s);
    }
    if let Some(p) = last {
        for t in gap_steps(p.ts, to) {
            step(t, (t - p.ts <= 120).then_some(p.rt), Some(p.ts));
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ampinvt::decode::{Alarms, ChargeBits, OutputBits};

    fn sample(ts: i64, batt_cv: u16) -> Sample {
        Sample {
            ts,
            rt: Realtime {
                alarms: Alarms(0),
                charge: ChargeBits(0),
                outputs: OutputBits(0),
                pv_dv: 0,
                batt_cv,
                charge_ca: 0,
                temp_int_dc: 200,
                temp_batt_dc: 100,
                today_wh: 0,
                total_wh: 0,
            },
            raw: None,
        }
    }

    fn rule(trigger: &str) -> Rule {
        Rule::parse(&format!(
            r#"{{"id":"t","trigger":{trigger},"actions":[{{"type":"notify","title":"x"}}]}}"#
        ))
        .unwrap()
    }

    #[test]
    fn replay_threshold_fires_and_resolves() {
        let r = rule(
            r#"{"type":"threshold","series":"batt_v","op":"<","value":12.0,"reset":12.4,"for_s":60}"#,
        );
        let mut v: Vec<Sample> = (0..10).map(|i| sample(i * 30, 1250)).collect();
        v.extend((10..20).map(|i| sample(i * 30, 1190)));
        v.extend((20..25).map(|i| sample(i * 30, 1250)));
        let h = replay(&r, &v, 800, &TimeZone::UTC).unwrap();
        let got: Vec<_> = h.iter().map(|x| (x.ts, x.decision)).collect();
        assert_eq!(got, vec![(360, "fire"), (600, "resolve")]);
    }

    #[test]
    fn replay_no_data_fires_in_the_gap() {
        let r = rule(r#"{"type":"no_data","for_s":100}"#);
        let v = vec![sample(0, 1250), sample(30, 1250), sample(1000, 1250)];
        let h = replay(&r, &v, 1000, &TimeZone::UTC).unwrap();
        let got: Vec<_> = h.iter().map(|x| (x.ts, x.decision)).collect();
        assert_eq!(got, vec![(130, "fire"), (1000, "resolve")]);
    }

    #[test]
    fn replay_refuses_events_and_dry_run_ignores_for_s() {
        let e = rule(r#"{"type":"event","name":"link.disconnected"}"#);
        assert!(replay(&e, &[], 0, &TimeZone::UTC).is_err());
        let r = rule(r#"{"type":"threshold","series":"batt_v","op":"<","value":12.0,"for_s":600}"#);
        let obs = Obs {
            realtime: Some(sample(0, 1190).rt),
            sample_ts: Some(0),
        };
        let d = dry_run(&r, &obs, 0, &TimeZone::UTC);
        assert_eq!(d.decision, "fire");
        let d = dry_run(&r, &Obs::default(), 0, &TimeZone::UTC);
        assert_eq!(d.decision, "nothing");
        assert!(d.note.is_some());
    }
}
