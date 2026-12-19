use super::*;
use ampinvt::decode::decode_b3;
use ampinvt::frame::{ReadKind, Request};
use ampinvt::sim::SimRegulator;
use jiff::tz::TimeZone;

fn rome() -> TimeZone {
    TimeZone::get(LOCAL_TZ).unwrap()
}

fn midnight(day: i8) -> i64 {
    jiff::civil::date(2026, 12, day)
        .at(0, 0, 0, 0)
        .to_zoned_datetime(rome())
        .unwrap()
        .timestamp()
        .as_second()
}

/// Una settimana a passi di 30 s: buco di raccolta il giorno 3 (10:00-11:00) e `today_wh` a zero alle 12 del giorno 4.
fn week() -> (Store, Vec<(i64, i64)>) {
    let s0 = midnight(1);
    let mut sim = SimRegulator::new();
    let mut s = Store::open_in_memory().unwrap();
    let mut totals = Vec::new();
    let mut zero_today = false;
    for k in 0..(7 * 2880) {
        let ts = s0 + k * 30;
        sim.advance(30);
        let off = ts - midnight(3);
        if (36_000..39_600).contains(&off) {
            continue;
        }
        let mut rt =
            decode_b3(&sim.respond(&Request::Read(ReadKind::B3).encode()).bytes()).unwrap();
        if ts >= midnight(4) + 43_200 && ts < midnight(5) {
            zero_today = true;
        }
        if zero_today && ts < midnight(5) {
            rt.today_wh = 0;
        }
        s.insert_sample(&Sample { ts, rt, raw: None }).unwrap();
        totals.push((ts, i64::from(rt.total_wh)));
    }
    s.recompute_all(&rome()).unwrap();
    (s, totals)
}

#[test]
fn rollup_week_with_gap_and_today_reset() {
    let (mut s, totals) = week();
    let n = i64::try_from(totals.len()).unwrap();
    let mut sum = |t: &str| -> i64 {
        s.conn()
            .query_row(&format!("SELECT sum(n) FROM {t}"), [], |r| r.get(0))
            .unwrap()
    };
    assert_eq!(sum("rollup_1m"), n);
    assert_eq!(sum("rollup_1h"), n);
    let last_before = |limit: i64| totals.iter().rev().find(|(t, _)| *t < limit).unwrap().1;
    for d in 2..=7i8 {
        let want = last_before(midnight(d + 1)) - last_before(midnight(d));
        let (e, gaps, gap_s, sec_sum): (i64, i64, i64, i64) = s
            .conn()
            .query_row(
                "SELECT energy_wh, gaps, gap_secs, secs_night+secs_bulk+secs_absorb+secs_float+secs_blocked \
                 FROM days WHERE date = ?1",
                [format!("2026-12-{d:02}")],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(e, want, "energia del giorno {d}");
        assert_eq!(
            (gaps, gap_s),
            if d == 3 { (1, 3630) } else { (0, 0) },
            "buchi del giorno {d}"
        );
        assert!(
            sec_sum <= 86_400 - gap_s && sec_sum > 86_000 - gap_s - 60,
            "secondi giorno {d}: {sec_sum}"
        );
        if d == 4 {
            assert!(e > 0, "l'azzeramento di today_wh non azzera l'energia");
        }
    }
    let (night, first): (Option<i64>, Option<i64>) = s
        .conn()
        .query_row(
            "SELECT night_min_cv, first_charge_ts FROM days WHERE date = '2026-12-02'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(night.is_some_and(|v| v > 1000));
    assert!(first.is_some_and(|t| t >= midnight(2) && t < midnight(3)));
}

#[test]
fn rollup_recompute_from_a_day_is_stable_and_import_fills_days() {
    let (mut s, _) = week();
    let dump = |s: &mut Store| -> Vec<i64> {
        let mut st = s
            .conn()
            .prepare("SELECT energy_wh FROM days ORDER BY date")
            .unwrap();
        st.query_map([], |r| r.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let before = dump(&mut s);
    s.recompute(&rome(), midnight(5) + 3600).unwrap();
    assert_eq!(dump(&mut s), before);

    let mut f = Store::open_in_memory().unwrap();
    let fixture = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/history-20.jsonl"
    );
    import_history(&mut f, fixture).unwrap();
    let days: i64 = f
        .conn()
        .query_row("SELECT count(*) FROM days", [], |r| r.get(0))
        .unwrap();
    assert!(days >= 1);
}

#[test]
fn rollup_retention_and_backup() {
    let (mut s, _) = week();
    let now = midnight(1) + 200 * 86_400;
    s.retain(now).unwrap();
    assert_eq!(s.sample_count().unwrap(), 0);
    let m: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM rollup_1m", [], |r| r.get(0))
        .unwrap();
    assert!(m > 0);
    s.retain(midnight(1) + 800 * 86_400).unwrap();
    let m: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM rollup_1m", [], |r| r.get(0))
        .unwrap();
    assert_eq!(m, 0);
    let days: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM days", [], |r| r.get(0))
        .unwrap();
    assert_eq!(days, 7);
    let p = std::env::temp_dir().join(format!("mpptd-backup-{}.sqlite", std::process::id()));
    s.backup_to(&p).unwrap();
    s.backup_to(&p).unwrap();
    let copy = Store::open(&p).unwrap();
    assert_eq!(copy.schema_version().unwrap(), s.schema_version().unwrap());
    drop(copy);
    std::fs::remove_file(&p).unwrap();
}

#[test]
fn rollup_recompute_missing_fills_gaps_from_last_day() {
    let (mut s, _) = week();
    // Simula un archivio fermo al giorno 2 mentre i campioni arrivano fino al giorno 7.
    let d3 = "2026-12-03";
    s.conn()
        .execute("DELETE FROM days WHERE date >= ?1", [d3])
        .unwrap();
    let before: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM days", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, 2);
    s.recompute_missing(&rome(), midnight(7) + 3600).unwrap();
    let after: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM days", [], |r| r.get(0))
        .unwrap();
    assert_eq!(after, 7);
    // Se `days` è vuota, ricalcola dall'inizio.
    s.conn().execute("DELETE FROM days", []).unwrap();
    s.recompute_missing(&rome(), midnight(7) + 3600).unwrap();
    let rebuilt: i64 = s
        .conn()
        .query_row("SELECT count(*) FROM days", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rebuilt, 7);
    // Una data illeggibile è un errore, non un ricalcolo da zero.
    s.conn()
        .execute(
            "UPDATE days SET date = 'rotta' WHERE date = '2026-12-01'",
            [],
        )
        .unwrap();
    assert!(s.recompute_missing(&rome(), midnight(7) + 3600).is_err());
}
