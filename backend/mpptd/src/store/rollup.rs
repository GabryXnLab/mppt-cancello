//! Aggregati (ARCHITETTURA §4): rollup a 1 min e 1 h, riepilogo giornaliero nel fuso locale, tenuta e copia notturna.
//! Tutto si ricalcola da `samples` a partire dalla mezzanotte locale di un istante: lo stesso percorso serve
//! sia al ricalcolo dopo un import sia all'aggiornamento corrente.

use super::{Store, StoreError};
use crate::derive::{phase_of, Phase};
use ampinvt::decode::{ChargeBits, OutputBits};
use jiff::tz::TimeZone;
use jiff::Timestamp;
use rusqlite::types::{Type, Value};
use rusqlite::Error::FromSqlConversionFailure;
use rusqlite::{params_from_iter, OptionalExtension};
use std::collections::BTreeMap;
use std::path::Path;

/// Fuso dei giorni (il cancello è in Italia).
pub const LOCAL_TZ: &str = "Europe/Rome";
/// Oltre questo intervallo fra due campioni c'è un buco di raccolta (4 letture da 30 s mancate).
pub const GAP_S: i64 = 120;
const KEEP_SAMPLES_S: i64 = 90 * 86_400;
const KEEP_1M_S: i64 = 730 * 86_400;

#[derive(Clone, Copy)]
struct Series {
    min: i64,
    max: i64,
    sum: i64,
}

impl Series {
    fn new(v: i64) -> Self {
        Self {
            min: v,
            max: v,
            sum: v,
        }
    }
    fn add(&mut self, v: i64) {
        self.min = self.min.min(v);
        self.max = self.max.max(v);
        self.sum += v;
    }
}

struct Agg {
    n: i64,
    batt: Series,
    charge: Series,
    pv: Series,
    temp_batt: Series,
    last_total_wh: i64,
    secs: [i64; 5],
}

struct Row {
    ts: i64,
    pv: i64,
    batt: i64,
    charge_ca: i64,
    temp_batt: i64,
    total_wh: i64,
    charge: ChargeBits,
    outputs: OutputBits,
}

#[derive(Default)]
struct Day {
    energy_wh: i64,
    batt_min: i64,
    batt_max: i64,
    night_min: Option<i64>,
    peak_charge: i64,
    peak_pv: i64,
    secs: [i64; 5],
    load_off: i64,
    first_charge: Option<i64>,
    first_float: Option<i64>,
    gaps: i64,
    gap_secs: i64,
}

fn slot(p: Phase) -> usize {
    match p {
        Phase::Night => 0,
        Phase::Bulk => 1,
        Phase::Absorb => 2,
        Phase::Float => 3,
        Phase::Blocked => 4,
    }
}

fn bump(map: &mut BTreeMap<i64, Agg>, t: i64, r: &Row, dt: i64, slot: usize) {
    let a = map.entry(t).or_insert_with(|| Agg {
        n: 0,
        batt: Series::new(r.batt),
        charge: Series::new(r.charge_ca),
        pv: Series::new(r.pv),
        temp_batt: Series::new(r.temp_batt),
        last_total_wh: 0,
        secs: [0; 5],
    });
    if a.n > 0 {
        a.batt.add(r.batt);
        a.charge.add(r.charge_ca);
        a.pv.add(r.pv);
        a.temp_batt.add(r.temp_batt);
    }
    a.n += 1;
    a.last_total_wh = r.total_wh;
    a.secs[slot] += dt;
}

fn write_aggs(
    tx: &rusqlite::Transaction,
    table: &str,
    map: &BTreeMap<i64, Agg>,
) -> rusqlite::Result<()> {
    let mut st = tx.prepare(&format!(
        "INSERT OR REPLACE INTO {table} VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)"
    ))?;
    for (t, a) in map {
        let mut v = vec![*t, a.n];
        for s in [a.batt, a.charge, a.pv, a.temp_batt] {
            v.extend([s.min, s.max, s.sum]);
        }
        v.push(a.last_total_wh);
        v.extend(a.secs);
        st.execute(params_from_iter(v))?;
    }
    Ok(())
}

fn date_of(tz: &TimeZone, ts: i64) -> String {
    let d = tz.to_datetime(Timestamp::from_second(ts).expect("ts valido"));
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

impl Store {
    /// Ricalcola minuti, ore e giorni dalla mezzanotte locale di `from_ts` in poi.
    pub fn recompute(&mut self, tz: &TimeZone, from_ts: i64) -> Result<(), StoreError> {
        let start = Timestamp::from_second(from_ts)
            .ok()
            .and_then(|t| t.to_zoned_datetime(tz.clone()).start_of_day().ok())
            .map_or(from_ts, |z| z.timestamp().as_second());
        let tx = self.conn().transaction()?;
        let prev: Option<i64> = tx
            .query_row(
                "SELECT total_wh FROM samples WHERE ts < ?1 ORDER BY ts DESC LIMIT 1",
                [start],
                |r| r.get(0),
            )
            .optional()?;
        let rows: Vec<Row> = {
            let mut st = tx.prepare(
                "SELECT ts, pv_dv, batt_cv, charge_ca, temp_batt_dc, total_wh, charge, outputs \
                 FROM samples WHERE ts >= ?1 ORDER BY ts",
            )?;
            let it = st.query_map([start], |r| {
                Ok(Row {
                    ts: r.get(0)?,
                    pv: r.get(1)?,
                    batt: r.get(2)?,
                    charge_ca: r.get(3)?,
                    temp_batt: r.get(4)?,
                    total_wh: r.get(5)?,
                    charge: ChargeBits(r.get(6)?),
                    outputs: OutputBits(r.get(7)?),
                })
            })?;
            it.collect::<Result<_, _>>()?
        };
        let (mut m1, mut h1) = (BTreeMap::new(), BTreeMap::new());
        let mut days: BTreeMap<String, Day> = BTreeMap::new();
        let mut last_total = prev;
        for (i, r) in rows.iter().enumerate() {
            let gap = rows.get(i + 1).map_or(0, |n| n.ts - r.ts);
            let dt = if gap > GAP_S { 0 } else { gap };
            let ph = phase_of(r.charge);
            bump(&mut m1, r.ts - r.ts.rem_euclid(60), r, dt, slot(ph));
            bump(&mut h1, r.ts - r.ts.rem_euclid(3600), r, dt, slot(ph));
            let d = days.entry(date_of(tz, r.ts)).or_insert_with(|| Day {
                batt_min: r.batt,
                batt_max: r.batt,
                ..Day::default()
            });
            // Energia dal contatore totale: un azzeramento di `today_wh` non conta.
            if let Some(p) = last_total {
                d.energy_wh += (r.total_wh - p).max(0);
            }
            last_total = Some(r.total_wh);
            d.batt_min = d.batt_min.min(r.batt);
            d.batt_max = d.batt_max.max(r.batt);
            if ph == Phase::Night {
                d.night_min = Some(d.night_min.map_or(r.batt, |m| m.min(r.batt)));
            }
            d.peak_charge = d.peak_charge.max(r.charge_ca);
            d.peak_pv = d.peak_pv.max(r.pv);
            d.secs[slot(ph)] += dt;
            if !r.outputs.dc_output_on() {
                d.load_off += dt;
            }
            if ph != Phase::Night && ph != Phase::Blocked {
                d.first_charge.get_or_insert(r.ts);
            }
            if ph == Phase::Float {
                d.first_float.get_or_insert(r.ts);
            }
            if gap > GAP_S {
                d.gaps += 1;
                d.gap_secs += gap;
            }
        }
        tx.execute("DELETE FROM rollup_1m WHERE t >= ?1", [start])?;
        tx.execute("DELETE FROM rollup_1h WHERE t >= ?1", [start])?;
        tx.execute("DELETE FROM days WHERE date >= ?1", [date_of(tz, start)])?;
        write_aggs(&tx, "rollup_1m", &m1)?;
        write_aggs(&tx, "rollup_1h", &h1)?;
        for (date, d) in &days {
            let mut v: Vec<Value> = vec![
                date.clone().into(),
                d.energy_wh.into(),
                d.batt_min.into(),
                d.batt_max.into(),
            ];
            v.extend([d.night_min.into(), d.peak_charge.into(), d.peak_pv.into()]);
            v.extend(d.secs.map(Value::from));
            v.extend([
                d.load_off.into(),
                d.first_charge.into(),
                d.first_float.into(),
                d.gaps.into(),
                d.gap_secs.into(),
            ]);
            tx.execute(
                "INSERT INTO days VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                params_from_iter(v),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Ricalcolo completo, dopo un import.
    pub fn recompute_all(&mut self, tz: &TimeZone) -> Result<(), StoreError> {
        self.recompute(tz, 0)
    }

    /// Recupera i rollup mancanti dall'ultimo giorno salvato in `days` (o dall'inizio se vuoto) fino a `now`.
    pub fn recompute_missing(&mut self, tz: &TimeZone, now: i64) -> Result<(), StoreError> {
        let last = self
            .conn()
            .query_row(
                "SELECT date FROM days ORDER BY date DESC LIMIT 1",
                [],
                |r| {
                    let s: String = r.get(0)?;
                    s.parse::<jiff::civil::Date>()
                        .map_err(|e| FromSqlConversionFailure(0, Type::Text, Box::new(e)))
                },
            )
            .optional()?;
        let from_ts = match last {
            None => 0,
            Some(d) => d
                .at(0, 0, 0, 0)
                .to_zoned_datetime(tz.clone())
                .map_err(|e| FromSqlConversionFailure(0, Type::Text, Box::new(e)))?
                .timestamp()
                .as_second()
                .min(now - 3600),
        };
        self.recompute(tz, from_ts)
    }

    /// Tenuta: campioni 90 giorni, rollup a 1 minuto 2 anni; ore e giorni restano.
    pub fn retain(&mut self, now: i64) -> Result<(), StoreError> {
        self.conn()
            .execute("DELETE FROM samples WHERE ts < ?1", [now - KEEP_SAMPLES_S])?;
        self.conn()
            .execute("DELETE FROM rollup_1m WHERE t < ?1", [now - KEEP_1M_S])?;
        Ok(())
    }

    /// Copia coerente per il backup (`VACUUM INTO`); sostituisce un file esistente.
    pub fn backup_to(&mut self, path: impl AsRef<Path>) -> Result<(), StoreError> {
        let path = path.as_ref();
        if path.exists() {
            std::fs::remove_file(path)?;
        }
        self.conn()
            .execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])?;
        Ok(())
    }
}
