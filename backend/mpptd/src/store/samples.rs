use super::{Store, StoreError};
use ampinvt::decode::{Alarms, ChargeBits, OutputBits, Realtime};
use std::path::Path;

/// Un campione nelle unità del frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sample {
    pub ts: i64,
    pub rt: Realtime,
    pub raw: Option<Vec<u8>>,
}

const INSERT: &str = "INSERT OR IGNORE INTO samples (ts, pv_dv, batt_cv, charge_ca, temp_int_dc, temp_batt_dc, \
    today_wh, total_wh, alarms, charge, outputs, raw) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)";

impl Store {
    /// `true` se inserito, `false` se esisteva già un campione a quel `ts`.
    pub fn insert_sample(&self, s: &Sample) -> Result<bool, StoreError> {
        let n = self.conn.execute(
            INSERT,
            (
                s.ts,
                s.rt.pv_dv,
                s.rt.batt_cv,
                s.rt.charge_ca,
                s.rt.temp_int_dc,
                s.rt.temp_batt_dc,
                s.rt.today_wh,
                s.rt.total_wh,
                s.rt.alarms.0,
                s.rt.charge.0,
                s.rt.outputs.0,
                &s.raw,
            ),
        )?;
        Ok(n == 1)
    }

    /// Campioni con `from <= ts <= to`, dal più vecchio (per rigiocare le regole).
    pub fn samples_between(&self, from: i64, to: i64) -> Result<Vec<Sample>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT ts, pv_dv, batt_cv, charge_ca, temp_int_dc, temp_batt_dc, today_wh, total_wh, \
             alarms, charge, outputs FROM samples WHERE ts BETWEEN ?1 AND ?2 ORDER BY ts",
        )?;
        let rows = st.query_map([from, to], |r| {
            Ok(Sample {
                ts: r.get(0)?,
                rt: Realtime {
                    pv_dv: r.get(1)?,
                    batt_cv: r.get(2)?,
                    charge_ca: r.get(3)?,
                    temp_int_dc: r.get(4)?,
                    temp_batt_dc: r.get(5)?,
                    today_wh: r.get(6)?,
                    total_wh: r.get(7)?,
                    alarms: Alarms(r.get(8)?),
                    charge: ChargeBits(r.get(9)?),
                    outputs: OutputBits(r.get(10)?),
                },
                raw: None,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn sample_count(&self) -> Result<i64, StoreError> {
        Ok(self
            .conn
            .query_row("SELECT count(*) FROM samples", [], |r| r.get(0))?)
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ImportReport {
    pub read: u64,
    pub inserted: u64,
    pub discarded: u64,
}

fn scaled(v: &serde_json::Value, key: &str, k: f64) -> Option<i64> {
    let x = v.get(key)?.as_f64()?;
    x.is_finite().then(|| (x * k).round() as i64)
}

fn parse_line(line: &str) -> Option<Sample> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let byte = |key| v.get(key)?.as_u64().and_then(|n| u8::try_from(n).ok());
    let rt = Realtime {
        alarms: ampinvt::decode::Alarms(byte("fault")?),
        charge: ampinvt::decode::ChargeBits(byte("charge_state")?),
        outputs: ampinvt::decode::OutputBits(byte("relay")?),
        pv_dv: u16::try_from(scaled(&v, "pv_v", 10.0)?).ok()?,
        batt_cv: u16::try_from(scaled(&v, "batt_v", 100.0)?).ok()?,
        charge_ca: u16::try_from(scaled(&v, "charge_a", 100.0)?).ok()?,
        temp_int_dc: i16::try_from(scaled(&v, "temp_mppt_c", 10.0)?).ok()?,
        temp_batt_dc: i16::try_from(scaled(&v, "temp_batt_c", 10.0)?).ok()?,
        today_wh: u32::try_from(scaled(&v, "today_wh", 1.0)?).ok()?,
        total_wh: u32::try_from(scaled(&v, "total_kwh", 1000.0)?).ok()?,
    };
    Some(Sample {
        ts: v.get("ts")?.as_i64()?,
        rt,
        raw: None,
    })
}

/// Importa `history.jsonl`; idempotente. Una riga malformata è scartata.
pub fn import_history(
    store: &mut Store,
    path: impl AsRef<Path>,
) -> Result<ImportReport, StoreError> {
    let text = std::fs::read_to_string(path)?;
    let mut rep = ImportReport::default();
    let tx = store.conn().transaction()?;
    {
        let mut st = tx.prepare(INSERT)?;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            rep.read += 1;
            let Some(s) = parse_line(line) else {
                rep.discarded += 1;
                continue;
            };
            let n = st.execute((
                s.ts,
                s.rt.pv_dv,
                s.rt.batt_cv,
                s.rt.charge_ca,
                s.rt.temp_int_dc,
                s.rt.temp_batt_dc,
                s.rt.today_wh,
                s.rt.total_wh,
                s.rt.alarms.0,
                s.rt.charge.0,
                s.rt.outputs.0,
                None::<Vec<u8>>,
            ))?;
            rep.inserted += n as u64;
        }
    }
    tx.commit()?;
    if rep.inserted > 0 {
        let tz = jiff::tz::TimeZone::get(super::LOCAL_TZ).expect("tzdb incorporato");
        store.recompute_all(&tz)?;
    }
    Ok(rep)
}
