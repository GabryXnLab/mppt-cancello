use super::*;
use ampinvt::frame::{Write, WriteData};
use ampinvt::sim::{Fault, SimRegulator};
use std::sync::atomic::Ordering;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};

use crate::link::bus::{spawn, BusConfig};

/// Lunedì 2026-12-07 12:00 a Roma.
const T0: i64 = 1_796_079_600 + 6 * 86_400 + 12 * 3600;

fn side(mut io: DuplexStream, mut sim: SimRegulator) {
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        while io.read_exact(&mut req).await.is_ok() {
            for c in sim.respond(&req).0 {
                if io.write_all(&c.bytes).await.is_err() {
                    return;
                }
            }
        }
    });
}

fn setup(sim: SimRegulator, cfg: PollConfig) -> (Poller, BusHandle, SharedStore) {
    let (a, b) = duplex(4096);
    side(b, sim);
    let (bus, _j) = spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: Duration::from_millis(150),
            silent_after: 3,
            ring: 256,
        },
    );
    let store: SharedStore = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let tz = TimeZone::get("Europe/Rome").unwrap();
    (Poller::new(bus.clone(), store.clone(), cfg, tz), bus, store)
}

fn awake_sim() -> SimRegulator {
    let mut s = SimRegulator::new();
    s.advance(3600);
    s
}

fn b2_count(bus: &BusHandle) -> usize {
    use crate::link::bus::Direction;
    bus.frames()
        .iter()
        .filter(|f| f.dir == Direction::Tx && f.bytes[1] == 0xB2)
        .count()
}

#[tokio::test]
async fn step_fills_cache_archive_and_counts_bytes() {
    let (p, bus, store) = setup(awake_sim(), PollConfig::default());
    assert!(p.snapshot(T0).stale);
    assert!(p.snapshot(T0).realtime.is_none());
    p.step(T0).await;
    let s = p.snapshot(T0 + 5);
    assert!(s.realtime.is_some() && s.settings.is_some());
    assert_eq!((s.age_s, s.stale), (Some(5), false));
    assert!(s.power_w.is_some() && s.phase.is_some() && s.day_energy_wh == Some(0));
    {
        let st = store.lock().unwrap();
        assert_eq!(st.sample_count().unwrap(), 1);
        assert_eq!(st.settings_sources().unwrap(), ["poll"]);
    }
    // B2 (8+64) e B3 (8+37)
    assert_eq!(bus.bytes().tx.load(Ordering::Relaxed), 16);
    assert_eq!(bus.bytes().rx.load(Ordering::Relaxed), 64 + 37);
    // vecchia = stale
    assert!(p.snapshot(T0 + 91).stale);
}

#[tokio::test]
async fn settings_every_ten_minutes_and_after_write() {
    let (p, bus, store) = setup(awake_sim(), PollConfig::default());
    p.step(T0).await;
    p.step(T0 + 30).await;
    assert_eq!(b2_count(&bus), 1);
    p.step(T0 + 600).await;
    assert_eq!(b2_count(&bus), 2);
    // scrittura nostra: B2 subito, sorgente post_write
    let w = Write::new(0x29, WriteData::U16(50)).unwrap();
    bus.request(Request::Write(w), Priority::Control, Duration::from_secs(5))
        .await
        .unwrap();
    p.note_write();
    p.step(T0 + 630).await;
    assert_eq!(b2_count(&bus), 3);
    let st = store.lock().unwrap();
    assert_eq!(st.settings_sources().unwrap(), ["poll", "post_write"]);
    assert_eq!(p.snapshot(T0 + 630).external_changes, 0);
}

#[tokio::test]
async fn settings_changed_without_our_write_is_external() {
    let (p, bus, store) = setup(awake_sim(), PollConfig::default());
    p.step(T0).await;
    let w = Write::new(0x29, WriteData::U16(50)).unwrap();
    bus.request(Request::Write(w), Priority::Control, Duration::from_secs(5))
        .await
        .unwrap();
    p.step(T0 + 600).await;
    assert_eq!(
        store.lock().unwrap().settings_sources().unwrap(),
        ["poll", "external"]
    );
    assert_eq!(p.snapshot(T0 + 600).external_changes, 1);
    // invariato: nessuna nuova riga
    p.step(T0 + 1200).await;
    assert_eq!(store.lock().unwrap().settings_sources().unwrap().len(), 2);
}

#[tokio::test]
async fn live_interval_tail_and_monthly_cap() {
    let cfg = PollConfig {
        live_tail: Duration::from_millis(200),
        monthly_cap_bytes: Some(250),
        ..PollConfig::default()
    };
    let (p, _bus, _store) = setup(awake_sim(), cfg);
    assert_eq!(p.interval(), Duration::from_secs(30));
    p.live_ping();
    assert_eq!(p.interval(), Duration::from_secs(3));
    assert!(p.snapshot(T0).live_active);
    // 146 byte per il primo ciclo, 45 per ogni B3 successivo: 250 si superano al quarto ciclo
    p.step(T0).await;
    assert_eq!(p.interval(), Duration::from_secs(3));
    p.step(T0 + 3).await;
    p.step(T0 + 6).await;
    p.step(T0 + 9).await;
    let s = p.snapshot(T0 + 9);
    assert!(s.live_capped);
    assert_eq!(p.interval(), Duration::from_secs(30));
    // il mese dopo il contatore riparte
    p.step(T0 + 30 * 86_400).await;
    assert!(!p.snapshot(T0 + 30 * 86_400).live_capped);
    // la coda del live scade
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(!p.snapshot(T0).live_active);
}

#[tokio::test]
async fn silence_keeps_last_reading_marked_stale() {
    let (a, b) = duplex(4096);
    let mut sim = awake_sim();
    sim.inject(Fault::Silence);
    // il primo B2 resta senza risposta, poi il simulatore risponde
    side(b, sim);
    let (bus, _j) = spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: Duration::from_millis(60),
            silent_after: 1,
            ring: 64,
        },
    );
    let store: SharedStore = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let p = Poller::new(
        bus,
        store,
        PollConfig::default(),
        TimeZone::get("Europe/Rome").unwrap(),
    );
    p.step(T0).await; // B2 muto, poi B3 risponde
    let s = p.snapshot(T0);
    assert!(s.realtime.is_some());
    assert!(s.settings.is_none());
    p.step(T0 + 30).await; // B2 ancora dovuto
    assert!(p.snapshot(T0 + 30).settings.is_some());
}

#[tokio::test]
async fn day_energy_and_clock_drift_from_sim_midnight() {
    let mut sim = SimRegulator::new();
    sim.set_total_wh(10_000);
    let (p, _bus, _store) = setup(sim, PollConfig::default());
    // lettura prima della mezzanotte locale, poi dopo: l'energia del giorno riparte da zero
    p.step(T0 + 11 * 3600 + 59 * 60).await; // 23:59
    p.step(T0 + 12 * 3600 + 60).await; // 00:01 del giorno dopo
    assert_eq!(p.snapshot(T0 + 12 * 3600 + 60).day_energy_wh, Some(0));
}

#[tokio::test]
async fn link_down_ends_the_poller_and_makes_the_cache_stale() {
    let (a, mut b) = duplex(4096);
    let mut sim = awake_sim();
    let elfin = tokio::spawn(async move {
        let mut req = [0u8; 8];
        while b.read_exact(&mut req).await.is_ok() {
            for c in sim.respond(&req).0 {
                if b.write_all(&c.bytes).await.is_err() {
                    return;
                }
            }
        }
    });
    let (bus, join) = spawn(
        a,
        BusConfig {
            gap: Duration::from_millis(1),
            response_timeout: Duration::from_millis(150),
            silent_after: 3,
            ring: 256,
        },
    );
    let store: SharedStore = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
    let p = Poller::new(bus, store, PollConfig::default(), TimeZone::UTC);
    let mut samples = p.subscribe_samples();
    let p2 = p.clone();
    let running = tokio::spawn(async move { p2.run().await });
    samples.recv().await.unwrap();

    elfin.abort();
    join.await.unwrap();
    let now = unix_now();
    assert!(
        p.snapshot(now).stale,
        "col collegamento chiuso la cache è vecchia"
    );
    // Il poller lascia il posto a quello della connessione nuova senza attendere l'intervallo a riposo (30 s).
    tokio::time::timeout(Duration::from_secs(2), running)
        .await
        .expect("poller ancora in attesa")
        .unwrap();
}
