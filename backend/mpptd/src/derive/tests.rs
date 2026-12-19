use super::*;
use ampinvt::decode::{decode_b3, ChargeBits};
use ampinvt::frame::{ReadKind, Request};
use ampinvt::sim::SimRegulator;

fn rome() -> TimeZone {
    TimeZone::get("Europe/Rome").unwrap()
}

/// Unix dell'ora locale di Roma (inverno, UTC+1) del giorno `day` di dicembre 2026.
fn rome_ts(day: i64, h: i64, m: i64, s: i64) -> i64 {
    // 2026-12-01 00:00 Roma
    1_796_079_600 + (day - 1) * 86_400 + h * 3600 + m * 60 + s
}

#[test]
fn power_and_phase() {
    let mut sim = SimRegulator::new();
    sim.advance(60);
    let reply = sim.respond(&Request::Read(ReadKind::B3).encode());
    let mut r = decode_b3(&reply.bytes()).unwrap();
    r.batt_cv = 1350;
    r.charge_ca = 1000;
    assert!((power_w(&r) - 135.0).abs() < 1e-9);
    for (bits, want) in [
        (0, Phase::Night),
        (1, Phase::Bulk),
        (1 | 2, Phase::Absorb),
        (1 | 8, Phase::Float),
        (1 | 8 | 0x40, Phase::Blocked),
    ] {
        r.charge = ChargeBits(bits);
        assert_eq!(phase(&r), want, "bits {bits:#x}");
    }
}

#[test]
fn rome_ts_is_local_midnight() {
    assert_eq!(seconds_of_day(&rome(), rome_ts(2, 0, 0, 0)), Some(0));
    assert_eq!(seconds_of_day(&rome(), rome_ts(2, 12, 30, 0)), Some(45_000));
}

#[test]
fn day_energy_uses_local_midnight_not_utc() {
    let mut d = DayEnergy::new(rome());
    assert_eq!(d.update(rome_ts(2, 10, 0, 0), 1000), Some(0));
    assert_eq!(d.update(rome_ts(2, 15, 0, 0), 1400), Some(400));
    // 22:59:30 UTC = 23:59:30 a Roma: ancora lo stesso giorno
    assert_eq!(d.update(rome_ts(2, 23, 59, 30), 1500), Some(500));
    // 23:00:30 UTC = 00:00:30 a Roma: giorno nuovo, riferimento = ultimo totale visto
    assert_eq!(d.update(rome_ts(3, 0, 0, 30), 1500), Some(0));
    assert_eq!(d.update(rome_ts(3, 9, 0, 0), 1650), Some(150));
}

#[test]
fn clock_drift_from_today_reset() {
    let mut c = ClockDrift::new(rome());
    assert_eq!(c.observe(rome_ts(2, 23, 0, 0), 800), None);
    // il regolatore azzera quando il suo orologio segna 00:00, ma l'ora reale è 00:10: è in ritardo di 10 min
    assert_eq!(c.observe(rome_ts(3, 0, 10, 0), 0), Some(-600));
    assert_eq!(c.observe(rome_ts(3, 9, 0, 0), 50), None);
    // azzera prima di mezzanotte: in anticipo di 5 min
    assert_eq!(c.observe(rome_ts(3, 23, 0, 0), 900), None);
    assert_eq!(c.observe(rome_ts(3, 23, 55, 0), 0), Some(300));
}
