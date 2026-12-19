//! Storico (ARCHITETTURA §5, gruppo storico): `/history`, `/history/days`, `/energy`, `/history/export.csv`.
//! Tutte chiedono `viewer`. Le serie sono colonnari (`t[]` + min/avg/max per serie) con passo scelto dal server
//! perché i punti non superino mai `MAX_POINTS` (`MAX_POINTS_CSV` per l'esportazione).

use axum::extract::{RawQuery, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use serde_json::{json, Value};

use super::{problem, AppState};
use crate::auth::{Principal, Role};
use crate::poll::unix_now;
use crate::store::{Point, Source, Store, StoreError, GAP_S, SCALE, SERIES};

const MAX_POINTS: i64 = 2000;
const MAX_POINTS_CSV: i64 = 100_000;
const DEFAULT_SPAN_S: i64 = 86_400;
const DAYS_DEFAULT: i64 = 90;
/// I rollup a 1 minuto si tengono 2 anni (`store::rollup`): più indietro si legge dalle ore.
const KEEP_1M_S: i64 = 730 * 86_400;
const UNITS: [&str; 4] = ["V", "V", "A", "°C"];

#[cfg(test)]
mod tests;

fn bad(detail: &str) -> Response {
    problem(StatusCode::BAD_REQUEST, "richiesta non valida", detail)
}

fn internal(detail: &str) -> Response {
    problem(StatusCode::INTERNAL_SERVER_ERROR, "errore interno", detail)
}

/// Valore grezzo del parametro `key` (assente: `None`); la sola codifica decodificata è la virgola.
fn param(raw: &Option<String>, key: &str) -> Option<String> {
    let v = raw
        .as_deref()?
        .split('&')
        .find_map(|kv| kv.strip_prefix(key)?.strip_prefix('='))?;
    Some(v.replace("%2C", ",").replace("%2c", ","))
}

fn int_param(raw: &Option<String>, key: &str) -> Result<Option<i64>, Response> {
    param(raw, key)
        .map(|v| {
            v.parse()
                .map_err(|_| bad(&format!("`{key}` deve essere un intero (secondi unix)")))
        })
        .transpose()
}

async fn blocking<T: Send + 'static>(
    st: &AppState,
    f: impl FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, Response> {
    let store = st.store.clone();
    tokio::task::spawn_blocking(move || {
        let s = store
            .lock()
            .map_err(|_| "archivio avvelenato".to_string())?;
        f(&s).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r)
    .map_err(|e| internal(&e))
}

/// Come leggere un intervallo: tabella, ampiezza del bucket in secondi (0 per i campioni).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Plan {
    pub src: Source,
    pub bucket: i64,
}

impl Plan {
    fn step_label(self) -> String {
        match self.bucket {
            0 => "raw".into(),
            60 => "1m".into(),
            3600 => "1h".into(),
            86_400 => "1d".into(),
            n => format!("{n}s"),
        }
    }
}

fn rollup_plan(min_bucket: i64, from: i64, to: i64, now: i64, max: i64) -> Plan {
    let need = (to - from + max - 2) / (max - 1);
    let bucket = min_bucket.max(need);
    let base = if bucket < 3600 && from >= now - KEEP_1M_S {
        60
    } else {
        3600
    };
    Plan {
        src: if base == 60 {
            Source::Rollup1m
        } else {
            Source::Rollup1h
        },
        bucket: (bucket + base - 1) / base * base,
    }
}

/// Sceglie risoluzione e bucket perché i punti siano ≤ `max`. `count` = campioni nell'intervallo (pigro).
pub(super) fn plan(
    step: &str,
    (from, to): (i64, i64),
    now: i64,
    max: i64,
    count: impl FnOnce() -> Result<i64, Response>,
) -> Result<Plan, Response> {
    let raw = Plan {
        src: Source::Samples,
        bucket: 0,
    };
    match step {
        "raw" => {
            if count()? > max {
                return Err(bad(
                    "troppi campioni per `step=raw`: restringi l'intervallo",
                ));
            }
            Ok(raw)
        }
        "auto" => {
            let n = count()?;
            if (1..=max).contains(&n) {
                Ok(raw)
            } else {
                Ok(rollup_plan(60, from, to, now, max))
            }
        }
        "1m" => Ok(rollup_plan(60, from, to, now, max)),
        "1h" => Ok(rollup_plan(3600, from, to, now, max)),
        "1d" => Ok(rollup_plan(86_400, from, to, now, max)),
        _ => Err(bad("`step` deve essere auto, raw, 1m, 1h o 1d")),
    }
}

/// Buchi di raccolta: tratti scoperti da bucket per più di `GAP_S`, bordi dell'intervallo compresi.
pub(super) fn gaps(points: &[Point], bucket: i64, from: i64, to: i64) -> Vec<[i64; 2]> {
    let mut out = Vec::new();
    let mut prev_end = from;
    for p in points {
        if p.t - prev_end > GAP_S {
            out.push([prev_end, p.t]);
        }
        prev_end = p.t + bucket;
    }
    if to - prev_end > GAP_S {
        out.push([prev_end, to]);
    }
    out
}

struct Table {
    plan: Plan,
    from: i64,
    to: i64,
    t: Vec<i64>,
    /// per serie scelta: nome, unità, min, avg, max
    cols: Vec<(&'static str, &'static str, [Vec<f64>; 3])>,
    gaps: Vec<[i64; 2]>,
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

fn table(points: &[Point], plan: Plan, from: i64, to: i64, sel: &[usize]) -> Table {
    let cols = sel
        .iter()
        .map(|&i| {
            let k = SCALE[i];
            let min = points.iter().map(|p| p.min[i] as f64 / k).collect();
            let max = points.iter().map(|p| p.max[i] as f64 / k).collect();
            let avg = points
                .iter()
                .map(|p| round3(p.sum[i] as f64 / p.n as f64 / k))
                .collect();
            (SERIES[i], UNITS[i], [min, avg, max])
        })
        .collect();
    Table {
        plan,
        from,
        to,
        t: points.iter().map(|p| p.t).collect(),
        cols,
        gaps: gaps(points, plan.bucket, from, to),
    }
}

struct Query {
    from: i64,
    to: i64,
    step: String,
    sel: Vec<usize>,
}

fn parse_query(q: &Option<String>, now: i64) -> Result<Query, Response> {
    let to = int_param(q, "to")?.unwrap_or(now);
    let from = int_param(q, "from")?.unwrap_or(to - DEFAULT_SPAN_S);
    if from >= to {
        return Err(bad("`from` deve precedere `to`"));
    }
    let sel = match param(q, "series") {
        None => (0..SERIES.len()).collect(),
        Some(s) => {
            s.split(',')
                .map(|n| {
                    SERIES.iter().position(|k| *k == n).ok_or_else(|| {
                        bad(&format!("serie sconosciuta `{n}`: {}", SERIES.join(", ")))
                    })
                })
                .collect::<Result<_, _>>()?
        }
    };
    Ok(Query {
        from,
        to,
        step: param(q, "step").unwrap_or_else(|| "auto".into()),
        sel,
    })
}

async fn load(st: &AppState, q: &Query, max: i64) -> Result<Table, Response> {
    let (from, to, step) = (q.from, q.to, q.step.clone());
    let sel = q.sel.clone();
    blocking(st, move |s| {
        // Gli errori di richiesta passano per `Err(Response)` fuori dal closure: qui si pianifica in due tempi.
        Ok(
            match plan(&step, (from, to), unix_now(), max, || {
                s.count_samples(from, to)
                    .map_err(|e| internal(&e.to_string()))
            }) {
                Err(r) => Err(r),
                Ok(p) => {
                    let pts = match p.src {
                        Source::Samples => s.history_raw(from, to)?,
                        src => s.history_rollup(src, from, to, p.bucket)?,
                    };
                    Ok(table(&pts, p, from, to, &sel))
                }
            },
        )
    })
    .await?
}

pub async fn history(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let query = match parse_query(&q, unix_now()) {
        Ok(q) => q,
        Err(r) => return r,
    };
    match load(&st, &query, MAX_POINTS).await {
        Ok(t) => Json(history_json(&t)).into_response(),
        Err(r) => r,
    }
}

fn history_json(t: &Table) -> Value {
    let series: serde_json::Map<String, Value> = t
        .cols
        .iter()
        .map(|(name, unit, [min, avg, max])| {
            (
                (*name).to_string(),
                json!({"unit": unit, "min": min, "avg": avg, "max": max}),
            )
        })
        .collect();
    json!({
        "from": t.from,
        "to": t.to,
        "step": t.plan.step_label(),
        "step_s": t.plan.bucket,
        "source": match t.plan.src {
            Source::Samples => "samples",
            Source::Rollup1m => "rollup_1m",
            Source::Rollup1h => "rollup_1h",
        },
        "gap_s": GAP_S,
        "t": t.t,
        "series": series,
        "gaps": t.gaps.iter().map(|g| json!({"from": g[0], "to": g[1]})).collect::<Vec<_>>(),
    })
}

fn csv_body(t: &Table) -> String {
    let mut out = String::from("t,time");
    for (name, _, _) in &t.cols {
        for agg in ["min", "avg", "max"] {
            out.push_str(&format!(",{name}_{agg}"));
        }
    }
    out.push_str(",gap\n");
    for (i, ts) in t.t.iter().enumerate() {
        let time = Timestamp::from_second(*ts).map_or_else(|_| String::new(), |x| x.to_string());
        out.push_str(&format!("{ts},{time}"));
        for (_, _, cols) in &t.cols {
            for c in cols {
                out.push_str(&format!(",{}", c[i]));
            }
        }
        // 1 = prima di questa riga c'è un buco di raccolta (un buco finale non ha riga).
        let gap = u8::from(t.gaps.iter().any(|g| g[1] == *ts));
        out.push_str(&format!(",{gap}\n"));
    }
    out
}

pub async fn export_csv(
    p: Principal,
    State(st): State<AppState>,
    RawQuery(q): RawQuery,
) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let query = match parse_query(&q, unix_now()) {
        Ok(q) => q,
        Err(r) => return r,
    };
    match load(&st, &query, MAX_POINTS_CSV).await {
        Ok(t) => (
            [
                (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"mppt-history.csv\"",
                ),
            ],
            csv_body(&t),
        )
            .into_response(),
        Err(r) => r,
    }
}

fn date_param(q: &Option<String>, key: &str) -> Result<Option<Date>, Response> {
    param(q, key)
        .map(|v| {
            v.parse::<Date>()
                .map_err(|_| bad(&format!("`{key}` deve essere una data YYYY-MM-DD")))
        })
        .transpose()
}

/// `from`/`to` come date locali; di default gli ultimi `DAYS_DEFAULT` giorni fino a oggi nel fuso del servizio.
fn date_range(st: &AppState, q: &Option<String>) -> Result<(Date, Date), Response> {
    let tz = TimeZone::get(&st.tz).map_err(|e| internal(&e.to_string()))?;
    let today = tz
        .to_datetime(Timestamp::from_second(unix_now()).expect("ora valida"))
        .date();
    let to = date_param(q, "to")?.unwrap_or(today);
    let from = match date_param(q, "from")? {
        Some(f) => f,
        None => to
            .checked_sub((DAYS_DEFAULT - 1).days())
            .map_err(|e| internal(&e.to_string()))?,
    };
    if from > to {
        return Err(bad("`from` deve precedere `to`"));
    }
    Ok((from, to))
}

fn opt<T: Into<Value>>(v: Option<T>) -> Value {
    v.map_or(Value::Null, Into::into)
}

pub async fn days(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let (from, to) = match date_range(&st, &q) {
        Ok(r) => r,
        Err(r) => return r,
    };
    let rows = match blocking(&st, move |s| {
        s.days_between(&from.to_string(), &to.to_string())
    })
    .await
    {
        Ok(r) => r,
        Err(r) => return r,
    };
    let items: Vec<Value> = rows
        .into_iter()
        .map(|d| {
            json!({
                "date": d.date,
                "energy_wh": d.energy_wh,
                "batt_min_v": d.batt_min_cv as f64 / 100.0,
                "batt_max_v": d.batt_max_cv as f64 / 100.0,
                "night_min_v": opt(d.night_min_cv.map(|v| v as f64 / 100.0)),
                "peak_charge_a": d.peak_charge_ca as f64 / 100.0,
                "peak_pv_v": d.peak_pv_dv as f64 / 10.0,
                "secs": {
                    "night": d.secs[0], "bulk": d.secs[1], "absorb": d.secs[2],
                    "float": d.secs[3], "blocked": d.secs[4], "load_off": d.secs[5],
                },
                "first_charge_ts": opt(d.first_charge_ts),
                "first_float_ts": opt(d.first_float_ts),
                "gaps": d.gaps,
                "gap_secs": d.gap_secs,
            })
        })
        .collect();
    Json(json!({"from": from.to_string(), "to": to.to_string(), "days": items})).into_response()
}

pub async fn energy(p: Principal, State(st): State<AppState>, RawQuery(q): RawQuery) -> Response {
    if let Err(e) = p.require(Role::Viewer) {
        return e.into();
    }
    let by = param(&q, "by").unwrap_or_else(|| "day".into());
    let len = match by.as_str() {
        "day" => 10,
        "month" => 7,
        "year" => 4,
        _ => return bad("`by` deve essere day, month o year"),
    };
    // Senza `from` i mesi e gli anni coprono tutto l'archivio, i giorni solo gli ultimi `DAYS_DEFAULT`.
    let (from, to) = if len == 10 || param(&q, "from").is_some() || param(&q, "to").is_some() {
        match date_range(&st, &q) {
            Ok(r) => (r.0.to_string(), r.1.to_string()),
            Err(r) => return r,
        }
    } else {
        ("0000-01-01".to_string(), "9999-12-31".to_string())
    };
    let rows = match blocking(&st, move |s| s.energy_by(len, &from, &to)).await {
        Ok(r) => r,
        Err(r) => return r,
    };
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| json!({"period": r.period, "energy_wh": r.energy_wh, "days": r.days, "gap_secs": r.gap_secs}))
        .collect();
    Json(json!({"by": by, "items": items})).into_response()
}
