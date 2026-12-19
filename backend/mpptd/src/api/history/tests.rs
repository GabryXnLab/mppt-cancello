use super::*;
use crate::store::Sample;
use ampinvt::decode::{Alarms, ChargeBits, OutputBits, Realtime};

fn rome() -> TimeZone {
    TimeZone::get(crate::store::LOCAL_TZ).unwrap()
}

const T0: i64 = 1_796_000_000;

/// 3 ore a passi di 30 s da `T0` con un buco di 20 minuti a un'ora dall'inizio; la tensione sale con `k`.
fn store() -> Store {
    let mut s = Store::open_in_memory().unwrap();
    for k in 0..360 {
        let ts = T0 + k * 30;
        if (T0 + 3600..T0 + 4800).contains(&ts) {
            continue;
        }
        let rt = Realtime {
            alarms: Alarms(0),
            charge: ChargeBits(0x10),
            outputs: OutputBits(0),
            pv_dv: 200,
            batt_cv: 1200 + (k % 7) as u16,
            charge_ca: 500,
            temp_int_dc: 300,
            temp_batt_dc: -50,
            today_wh: 0,
            total_wh: 1000 + k as u32,
        };
        s.insert_sample(&Sample { ts, rt, raw: None }).unwrap();
    }
    s.recompute_all(&rome()).unwrap();
    s
}

fn no_count() -> Result<i64, Response> {
    panic!("conteggio non richiesto")
}

#[test]
fn plan_keeps_points_under_the_limit() {
    let now = 1_800_000_000;
    for span in [
        3600,
        86_400,
        7 * 86_400,
        90 * 86_400,
        400 * 86_400,
        3000 * 86_400,
    ] {
        for step in ["auto", "1m", "1h", "1d"] {
            let p = plan(step, (now - span, now), now, MAX_POINTS, || Ok(1_000_000)).unwrap();
            assert!(p.bucket > 0);
            assert!(
                span / p.bucket < MAX_POINTS,
                "{step} su {span}s: bucket {}",
                p.bucket
            );
            let base = if p.src == Source::Rollup1m { 60 } else { 3600 };
            assert_eq!(p.bucket % base, 0);
        }
    }
    let day = plan("auto", (now - 86_400, now), now, MAX_POINTS, || {
        Ok(1_000_000)
    })
    .unwrap();
    assert_eq!((day.src, day.bucket), (Source::Rollup1m, 60));
    let week = plan("auto", (now - 7 * 86_400, now), now, MAX_POINTS, || {
        Ok(1_000_000)
    })
    .unwrap();
    assert_eq!((week.src, week.bucket), (Source::Rollup1m, 360));
    let old = plan(
        "1m",
        (now - 800 * 86_400, now - 790 * 86_400),
        now,
        MAX_POINTS,
        no_count,
    )
    .unwrap();
    assert_eq!(
        old.src,
        Source::Rollup1h,
        "oltre 2 anni i minuti non esistono più"
    );
    let few = plan("auto", (now - 3600, now), now, MAX_POINTS, || Ok(120)).unwrap();
    assert_eq!(few.src, Source::Samples);
    let none = plan("auto", (now - 3600, now), now, MAX_POINTS, || Ok(0)).unwrap();
    assert_eq!(none.src, Source::Rollup1m);
    assert!(plan("raw", (now - 86_400, now), now, MAX_POINTS, || Ok(2001)).is_err());
    assert!(plan("2h", (0, 10), now, MAX_POINTS, no_count).is_err());
}

#[test]
fn gaps_include_edges_and_missing_buckets() {
    let pt = |t| Point {
        t,
        n: 1,
        min: [0; 4],
        max: [0; 4],
        sum: [0; 4],
    };
    let pts = [pt(1000), pt(1030), pt(1060), pt(1500)];
    assert_eq!(gaps(&pts, 0, 1000, 1500), vec![[1060, 1500]]);
    assert_eq!(gaps(&pts, 0, 1000, 1700), vec![[1060, 1500], [1500, 1700]]);
    assert_eq!(gaps(&pts, 0, 800, 1500), vec![[800, 1000], [1060, 1500]]);
    // Bucket da 60 s consecutivi: nessun buco; salto di 5 minuti: sì.
    let m = [pt(0), pt(60), pt(120), pt(420)];
    assert_eq!(gaps(&m, 60, 0, 480), vec![[180, 420]]);
    assert_eq!(gaps(&[], 60, 10, 20), Vec::<[i64; 2]>::new());
    assert_eq!(gaps(&[], 60, 10, 500), vec![[10, 500]]);
}

#[test]
fn raw_and_rollup_series_agree_with_the_store() {
    let s = store();
    let (from, to) = (T0, T0 + 10_800);
    let raw = plan("raw", (from, to), T0 + 20_000, MAX_POINTS, || {
        s.count_samples(from, to)
            .map_err(|e| internal(&e.to_string()))
    })
    .unwrap();
    let pts = s.history_raw(from, to).unwrap();
    assert_eq!(pts.len(), 360 - 40);
    let t = table(&pts, raw, from, to, &[0, 1, 2, 3]);
    assert_eq!(t.gaps, vec![[T0 + 3570, T0 + 4800]]);
    let j = history_json(&t);
    assert_eq!(j["step"], "raw");
    assert_eq!(j["series"]["temp_batt_c"]["min"][0], -5.0);
    assert_eq!(j["series"]["pv_v"]["avg"][0], 20.0);
    assert_eq!(j["series"]["charge_a"]["max"][0], 5.0);
    assert_eq!(j["gaps"][0]["to"], T0 + 4800);

    let mins = s.history_rollup(Source::Rollup1m, from, to, 300).unwrap();
    let total: i64 = mins.iter().map(|p| p.n).sum();
    assert_eq!(total, 320);
    let first = &mins[0];
    assert!((1..=10).contains(&first.n));
    assert!(first.min[0] <= first.sum[0] / first.n && first.sum[0] / first.n <= first.max[0]);
    let hours = s.history_rollup(Source::Rollup1h, from, to, 3600).unwrap();
    assert_eq!(hours.iter().map(|p| p.n).sum::<i64>(), 320);
    let tm = table(
        &mins,
        Plan {
            src: Source::Rollup1m,
            bucket: 300,
        },
        from,
        to,
        &[0],
    );
    assert_eq!(tm.cols.len(), 1);
    assert!(tm.cols[0].2[0][0] <= tm.cols[0].2[1][0] && tm.cols[0].2[1][0] <= tm.cols[0].2[2][0]);
    assert_eq!(history_json(&tm)["step"], "300s");
}

#[test]
fn csv_marks_the_row_after_a_gap() {
    let s = store();
    let (from, to) = (T0, T0 + 10_800);
    let pts = s.history_raw(from, to).unwrap();
    let t = table(
        &pts,
        Plan {
            src: Source::Samples,
            bucket: 0,
        },
        from,
        to,
        &[0, 2],
    );
    let csv = csv_body(&t);
    let mut lines = csv.lines();
    assert_eq!(
        lines.next().unwrap(),
        "t,time,batt_v_min,batt_v_avg,batt_v_max,charge_a_min,charge_a_avg,charge_a_max,gap"
    );
    let rows: Vec<&str> = lines.collect();
    assert_eq!(rows.len(), pts.len());
    let flagged: Vec<&&str> = rows.iter().filter(|r| r.ends_with(",1")).collect();
    assert_eq!(flagged.len(), 1);
    assert!(flagged[0].starts_with(&format!("{},", T0 + 4800)));
    assert!(rows[0].contains("Z,"));
}

#[test]
fn days_and_energy_group_by_period() {
    let s = store();
    let all = s.days_between("2000-01-01", "2100-01-01").unwrap();
    assert!(!all.is_empty());
    assert_eq!(all[0].gaps, 1);
    let day_total: i64 = all.iter().map(|d| d.energy_wh).sum();
    let months = s.energy_by(7, "2000-01-01", "2100-01-01").unwrap();
    let years = s.energy_by(4, "2000-01-01", "2100-01-01").unwrap();
    assert_eq!(months.iter().map(|m| m.energy_wh).sum::<i64>(), day_total);
    assert_eq!(years.len(), 1);
    assert_eq!(years[0].days, all.len() as i64);
    assert_eq!(
        s.energy_by(10, "2000-01-01", "2100-01-01").unwrap().len(),
        all.len()
    );
    assert!(s
        .days_between("1999-01-01", "1999-12-31")
        .unwrap()
        .is_empty());
}
