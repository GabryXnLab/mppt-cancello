use super::*;
use ampinvt::frame::{Action, ReadKind};
use ampinvt::sim::{Fault, SimRegulator};
use tokio::io::{duplex, DuplexStream};

type Log = Arc<Mutex<Vec<(Instant, [u8; 8])>>>;

/// Finto regolatore sull'altro capo del duplex: registra ogni richiesta e risponde con il simulatore.
fn sim_side(
    mut io: DuplexStream,
    mut sim: SimRegulator,
    log: Log,
) -> tokio::task::JoinHandle<SimRegulator> {
    tokio::spawn(async move {
        let mut req = [0u8; 8];
        while io.read_exact(&mut req).await.is_ok() {
            log.lock().unwrap().push((Instant::now(), req));
            for c in sim.respond(&req).0 {
                tokio::time::sleep(Duration::from_millis(c.delay_ms)).await;
                if io.write_all(&c.bytes).await.is_err() {
                    return sim;
                }
            }
        }
        sim
    })
}

fn setup(
    sim: SimRegulator,
) -> (
    BusHandle,
    tokio::task::JoinHandle<()>,
    Log,
    tokio::task::JoinHandle<SimRegulator>,
) {
    let (a, b) = duplex(4096);
    let log = Log::default();
    let side = sim_side(b, sim, log.clone());
    let (h, j) = spawn(a, BusConfig::default());
    (h, j, log, side)
}

const LONG: Duration = Duration::from_secs(60);

#[tokio::test(start_paused = true)]
async fn read_roundtrip_and_ring() {
    let (h, _j, _log, _s) = setup(SimRegulator::new());
    let r = h
        .request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
        .await
        .unwrap();
    assert!(matches!(r, Response::Read(ReadKind::B3, f) if f.len() == 37));
    assert_eq!(h.state(), LinkState::Online);
    let fr = h.frames();
    assert_eq!(
        (fr[0].dir, fr[0].outcome, fr[0].bytes.len()),
        (Direction::Tx, Outcome::Ok, 8)
    );
    assert_eq!(
        (fr[1].dir, fr[1].outcome, fr[1].bytes.len()),
        (Direction::Rx, Outcome::Ok, 37)
    );
}

#[tokio::test(start_paused = true)]
async fn priorities_and_gap() {
    let (h, _j, log, _s) = setup(SimRegulator::new());
    // A parte subito; B, C, D si accodano mentre A è in volo (il bus aspetta la pausa prima di inviare).
    let a = tokio::spawn({
        let h = h.clone();
        async move {
            h.request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
                .await
        }
    });
    tokio::task::yield_now().await;
    let b = tokio::spawn({
        let h = h.clone();
        async move {
            h.request(Request::Read(ReadKind::B1), Priority::Poll, LONG)
                .await
        }
    });
    let c = tokio::spawn({
        let h = h.clone();
        async move {
            h.request(Request::Read(ReadKind::B2), Priority::Interactive, LONG)
                .await
        }
    });
    let d = tokio::spawn({
        let h = h.clone();
        async move {
            h.request(Request::Command(Action::Backlight), Priority::Control, LONG)
                .await
        }
    });
    for t in [a, b, c, d] {
        t.await.unwrap().unwrap();
    }
    let log = log.lock().unwrap();
    let order: Vec<u8> = log.iter().map(|(_, f)| f[1]).collect();
    assert_eq!(order, vec![0xB3, 0xC0, 0xB2, 0xB1]);
    for w in log.windows(2) {
        assert!(w[1].0 - w[0].0 >= Duration::from_millis(150));
    }
}

#[tokio::test(start_paused = true)]
async fn expired_request_is_never_sent() {
    let mut sim = SimRegulator::new();
    sim.inject(Fault::Delay { ms: 2000 });
    let (h, _j, log, _s) = setup(sim);
    let slow = tokio::spawn({
        let h = h.clone();
        async move {
            h.request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
                .await
        }
    });
    tokio::task::yield_now().await;
    let late = h
        .request(
            Request::Command(Action::BlockCharge),
            Priority::Control,
            Duration::from_millis(500),
        )
        .await;
    assert_eq!(late, Err(BusError::Expired));
    slow.await.unwrap().unwrap();
    assert!(
        log.lock().unwrap().iter().all(|(_, f)| f[1] != 0xC0),
        "il comando scaduto è stato inviato"
    );
}

#[tokio::test(start_paused = true)]
async fn timeout_is_not_retried_and_three_in_a_row_make_it_silent() {
    let mut sim = SimRegulator::new();
    for _ in 0..3 {
        sim.inject(Fault::Silence);
    }
    let (h, _j, log, _s) = setup(sim);
    for i in 1..=3 {
        let r = h
            .request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
            .await;
        assert_eq!(r, Err(BusError::Timeout));
        assert_eq!(log.lock().unwrap().len(), i, "un solo invio per richiesta");
    }
    assert_eq!(h.state(), LinkState::Silent);
    h.request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
        .await
        .unwrap();
    assert_eq!(h.state(), LinkState::Online);
}

#[tokio::test(start_paused = true)]
async fn write_with_no_answer_is_failed_once() {
    let mut sim = SimRegulator::new();
    sim.inject(Fault::Silence);
    let (h, _j, log, _s) = setup(sim);
    let r = h
        .request(
            Request::Command(Action::BlockCharge),
            Priority::Control,
            LONG,
        )
        .await;
    assert_eq!(r, Err(BusError::Timeout));
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(log.lock().unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn faults_checksum_split_garbage() {
    let mut sim = SimRegulator::new();
    sim.inject(Fault::BadChecksum);
    sim.inject(Fault::Split { at: 10 });
    sim.inject(Fault::Garbage(vec![0xFF, 0x00, 0x17]));
    let (h, _j, _log, _s) = setup(sim);
    let b3 = Request::Read(ReadKind::B3);
    assert_eq!(
        h.request(b3, Priority::Poll, LONG).await,
        Err(BusError::Timeout)
    );
    assert!(h.frames().iter().any(|f| f.outcome == Outcome::Checksum));
    assert!(h.request(b3, Priority::Poll, LONG).await.is_ok());
    assert!(h.request(b3, Priority::Poll, LONG).await.is_ok());
    assert!(h.frames().iter().any(|f| f.outcome == Outcome::Resync));
}

#[tokio::test(start_paused = true)]
async fn stale_answer_to_another_command_is_ignored() {
    // Dopo un timeout la risposta tardiva (B3) non deve essere presa per la risposta alla richiesta seguente (B2).
    let mut sim = SimRegulator::new();
    sim.inject(Fault::Delay { ms: 3500 });
    let (h, _j, _log, _s) = setup(sim);
    assert_eq!(
        h.request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
            .await,
        Err(BusError::Timeout)
    );
    let r = h
        .request(Request::Read(ReadKind::B2), Priority::Poll, LONG)
        .await
        .unwrap();
    assert!(matches!(r, Response::Read(ReadKind::B2, _)));
}

#[tokio::test(start_paused = true)]
async fn closed_transport_ends_the_bus() {
    let (h, j, _log, side) = setup(SimRegulator::new());
    side.abort();
    let r = h
        .request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
        .await;
    assert_eq!(r, Err(BusError::Closed));
    j.await.unwrap();
    assert_eq!(
        h.request(Request::Read(ReadKind::B3), Priority::Poll, LONG)
            .await,
        Err(BusError::Closed)
    );
}

#[tokio::test(start_paused = true)]
async fn a_late_refusal_of_another_action_is_not_this_ones() {
    // `load_on` rifiutato (uscita non remota) con 3,5 s di ritardo: non deve sembrare il rifiuto di `block_charge`.
    let mut sim = SimRegulator::new();
    sim.inject(Fault::Delay { ms: 3500 });
    let (h, _j, _log, _s) = setup(sim);
    let late = Request::Command(Action::LoadOnAfterOff);
    assert_eq!(
        h.request(late, Priority::Control, LONG).await,
        Err(BusError::Timeout)
    );
    let r = h
        .request(
            Request::Command(Action::BlockCharge),
            Priority::Control,
            LONG,
        )
        .await;
    assert!(matches!(r, Ok(Response::Echo(e)) if e[2] == 2), "{r:?}");
}
