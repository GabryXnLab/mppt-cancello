//! Letture dello storico per l'API (ARCHITETTURA §4-§5): serie a passo variabile da `samples`, `rollup_1m` o
//! `rollup_1h`, e riepiloghi giornalieri da `days`. Valori nelle unità del frame (dV, cV, cA, d°C).

use super::{Store, StoreError};

/// Le quattro serie dei rollup, nell'ordine delle colonne di `Point`.
pub const SERIES: [&str; 4] = ["batt_v", "pv_v", "charge_a", "temp_batt_c"];
/// Unità del frame per volt/ampere/grado di ciascuna serie.
pub const SCALE: [f64; 4] = [100.0, 10.0, 100.0, 10.0];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Samples,
    Rollup1m,
    Rollup1h,
}

/// Un bucket: `n` campioni e min/somma/max di ciascuna serie.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point {
    pub t: i64,
    pub n: i64,
    pub min: [i64; 4],
    pub max: [i64; 4],
    pub sum: [i64; 4],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayRow {
    pub date: String,
    pub energy_wh: i64,
    pub batt_min_cv: i64,
    pub batt_max_cv: i64,
    pub night_min_cv: Option<i64>,
    pub peak_charge_ca: i64,
    pub peak_pv_dv: i64,
    /// notte, bulk, absorb, float, bloccato, carico spento
    pub secs: [i64; 6],
    pub first_charge_ts: Option<i64>,
    pub first_float_ts: Option<i64>,
    pub gaps: i64,
    pub gap_secs: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnergyRow {
    pub period: String,
    pub energy_wh: i64,
    pub days: i64,
    pub gap_secs: i64,
}

impl Store {
    /// Campioni con `from <= ts <= to`.
    pub fn count_samples(&self, from: i64, to: i64) -> Result<i64, StoreError> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM samples WHERE ts BETWEEN ?1 AND ?2",
            [from, to],
            |r| r.get(0),
        )?)
    }

    /// Un punto per campione.
    pub fn history_raw(&self, from: i64, to: i64) -> Result<Vec<Point>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT ts, batt_cv, pv_dv, charge_ca, temp_batt_dc FROM samples \
             WHERE ts BETWEEN ?1 AND ?2 ORDER BY ts",
        )?;
        let rows = st.query_map([from, to], |r| {
            let v = [r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?];
            Ok(Point {
                t: r.get(0)?,
                n: 1,
                min: v,
                max: v,
                sum: v,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Rollup raggruppati in bucket di `bucket` secondi (multiplo della base della tabella, allineati all'epoca).
    pub fn history_rollup(
        &self,
        src: Source,
        from: i64,
        to: i64,
        bucket: i64,
    ) -> Result<Vec<Point>, StoreError> {
        let table = match src {
            Source::Rollup1m => "rollup_1m",
            Source::Rollup1h => "rollup_1h",
            Source::Samples => unreachable!("i campioni non sono un rollup"),
        };
        let mut st = self.conn.prepare(&format!(
            "SELECT t - (t % ?3) AS b, sum(n), \
             min(batt_min), min(pv_min), min(charge_min), min(temp_batt_min), \
             max(batt_max), max(pv_max), max(charge_max), max(temp_batt_max), \
             sum(batt_sum), sum(pv_sum), sum(charge_sum), sum(temp_batt_sum) \
             FROM {table} WHERE t BETWEEN ?1 AND ?2 GROUP BY b ORDER BY b"
        ))?;
        // Il primo bucket può iniziare prima di `from`: lo si include intero.
        let rows = st.query_map([from - from.rem_euclid(bucket), to, bucket], |r| {
            let g = |o: usize| -> rusqlite::Result<[i64; 4]> {
                Ok([r.get(o)?, r.get(o + 1)?, r.get(o + 2)?, r.get(o + 3)?])
            };
            Ok(Point {
                t: r.get(0)?,
                n: r.get(1)?,
                min: g(2)?,
                max: g(6)?,
                sum: g(10)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Giorni con `from <= date <= to` (stringhe `YYYY-MM-DD`), dal più vecchio.
    pub fn days_between(&self, from: &str, to: &str) -> Result<Vec<DayRow>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT date, energy_wh, batt_min_cv, batt_max_cv, night_min_cv, peak_charge_ca, peak_pv_dv, \
             secs_night, secs_bulk, secs_absorb, secs_float, secs_blocked, secs_load_off, \
             first_charge_ts, first_float_ts, gaps, gap_secs \
             FROM days WHERE date BETWEEN ?1 AND ?2 ORDER BY date",
        )?;
        let rows = st.query_map([from, to], |r| {
            Ok(DayRow {
                date: r.get(0)?,
                energy_wh: r.get(1)?,
                batt_min_cv: r.get(2)?,
                batt_max_cv: r.get(3)?,
                night_min_cv: r.get(4)?,
                peak_charge_ca: r.get(5)?,
                peak_pv_dv: r.get(6)?,
                secs: [
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                ],
                first_charge_ts: r.get(13)?,
                first_float_ts: r.get(14)?,
                gaps: r.get(15)?,
                gap_secs: r.get(16)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Energia sommata per periodo: `len` = 10 (giorno), 7 (mese) o 4 (anno) caratteri della data.
    pub fn energy_by(
        &self,
        len: usize,
        from: &str,
        to: &str,
    ) -> Result<Vec<EnergyRow>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT substr(date, 1, ?3) AS p, sum(energy_wh), count(*), sum(gap_secs) \
             FROM days WHERE date BETWEEN ?1 AND ?2 GROUP BY p ORDER BY p",
        )?;
        let rows = st.query_map(rusqlite::params![from, to, len as i64], |r| {
            Ok(EnergyRow {
                period: r.get(0)?,
                energy_wh: r.get(1)?,
                days: r.get(2)?,
                gap_secs: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}
