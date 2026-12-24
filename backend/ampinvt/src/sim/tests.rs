use super::*;
use crate::decode::{decode_b1, decode_b2, decode_b3};
use crate::frame::{Clock, Event, FrameReader, Request, Response, Write, WriteData};

fn ask(sim: &mut SimRegulator, r: Request) -> Reply {
    sim.respond(&r.encode())
}

fn one(reply: &Reply) -> Response {
    let ev = FrameReader::new().push(&reply.bytes());
    match ev.as_slice() {
        [Event::Frame(r)] => r.clone(),
        e => panic!("atteso un frame, visto {e:?}"),
    }
}

fn read(sim: &mut SimRegulator, k: ReadKind) -> Vec<u8> {
    match one(&ask(sim, Request::Read(k))) {
        Response::Read(_, f) => f,
        r => panic!("{r:?}"),
    }
}

fn write(sim: &mut SimRegulator, code: u8, data: WriteData) -> Response {
    one(&ask(sim, Request::Write(Write::new(code, data).unwrap())))
}

#[test]
fn initial_settings_are_the_2026_12_08_ones() {
    let mut sim = SimRegulator::new();
    let b2 = decode_b2(&read(&mut sim, ReadKind::B2)).unwrap();
    assert_eq!(
        (b2.charge_cv, b2.float_cv, b2.cutoff_cv, b2.model_code),
        (1450, 1380, 1050, 1)
    );
    let b1 = decode_b1(&read(&mut sim, ReadKind::B1)).unwrap();
    assert_eq!(b1.settings, b2);
    let b3 = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    assert_eq!(b1.realtime, b3);
    assert!(b3.outputs.dc_output_on());
}

#[test]
fn sun_charges_the_battery_and_night_discharges_it() {
    let mut sim = SimRegulator::new();
    let v0 = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    sim.advance(3600);
    let v1 = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    assert!(
        v1.charge_ca > 0 && v1.charge.charging() && v1.today_wh > 0 && v1.total_wh > v0.total_wh
    );
    sim.advance(4 * 3600); // 17:00: batteria al massimo
    let peak = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    sim.advance(6 * 3600); // 23:00
    let night = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    assert_eq!(night.charge_ca, 0);
    assert!(night.batt_cv < peak.batt_cv && peak.batt_cv > v1.batt_cv);
    sim.advance(2 * 3600); // oltre mezzanotte: l'energia del giorno riparte da zero
    assert_eq!(
        decode_b3(&read(&mut sim, ReadKind::B3)).unwrap().today_wh,
        0
    );
}

#[test]
fn echo_without_effect_leaves_params_unchanged() {
    let mut sim = SimRegulator::new();
    let before = sim.settings().float_cv;
    sim.inject(Fault::EchoNoEffect);
    let req = Request::Write(Write::new(0x22, WriteData::U16(before + 10)).unwrap());
    assert_eq!(one(&ask(&mut sim, req)), Response::Echo(req.encode()));
    assert_eq!(sim.settings().float_cv, before);
}

#[test]
fn write_is_echoed_applied_and_reread() {
    let mut sim = SimRegulator::new();
    let req = Request::Write(Write::new(0x22, WriteData::U16(1360)).unwrap());
    assert_eq!(one(&ask(&mut sim, req)), Response::Echo(req.encode()));
    assert_eq!(
        decode_b2(&read(&mut sim, ReadKind::B2)).unwrap().float_cv,
        1360
    );
    // fasce orarie: 4 byte, una cifra ciascuno
    write(&mut sim, 0x2D, WriteData::U32(0x0007_0300));
    assert_eq!(
        sim.settings().slots[0],
        crate::decode::Time {
            hour: 7,
            minute: 30
        }
    );
}

#[test]
fn rejections_use_ee_with_the_right_reason() {
    let mut sim = SimRegulator::new();
    // 0x24 non esiste: EE 02. Corrente oltre il limite hardware: EE 03. Carico con modalità ≠ 4: EE 01.
    let unknown = [1, WRITE_CMD, 0x24, 0, 0, 0, 1, 0];
    let mut unknown = unknown;
    unknown[7] = checksum(&unknown[..7]);
    assert_eq!(
        one(&sim.respond(&unknown)),
        Response::Error {
            reason: crate::frame::ErrorReason::UnknownParam,
            cmd: WRITE_CMD,
            code: 0x24
        }
    );
    assert_eq!(
        write(&mut sim, 0x25, WriteData::U16(6001)),
        Response::Error {
            reason: crate::frame::ErrorReason::OutOfRange,
            cmd: WRITE_CMD,
            code: 0x25
        }
    );
    assert!(matches!(
        one(&ask(&mut sim, Request::Command(Action::LoadOff))),
        Response::Error {
            reason: crate::frame::ErrorReason::State,
            ..
        }
    ));
    assert!(decode_b3(&read(&mut sim, ReadKind::B3))
        .unwrap()
        .outputs
        .dc_output_on());
}

#[test]
fn load_is_commandable_only_in_remote_mode_and_block_sets_bit6() {
    let mut sim = SimRegulator::new();
    write(&mut sim, 0x0C, WriteData::U8(4));
    assert!(matches!(
        one(&ask(&mut sim, Request::Command(Action::LoadOff))),
        Response::Echo(_)
    ));
    assert!(!decode_b3(&read(&mut sim, ReadKind::B3))
        .unwrap()
        .outputs
        .dc_output_on());
    ask(&mut sim, Request::Command(Action::LoadOnAfterOff));
    assert!(decode_b3(&read(&mut sim, ReadKind::B3))
        .unwrap()
        .outputs
        .dc_output_on());
    ask(&mut sim, Request::Command(Action::BlockCharge));
    sim.advance(3600);
    let b = decode_b3(&read(&mut sim, ReadKind::B3)).unwrap();
    assert!(b.charge.blocked_remotely() && b.charge_ca == 0);
    ask(&mut sim, Request::Command(Action::AllowCharge));
    assert!(!decode_b3(&read(&mut sim, ReadKind::B3))
        .unwrap()
        .charge
        .blocked_remotely());
    for a in [Action::SilenceBuzzer, Action::Backlight] {
        assert!(matches!(
            one(&ask(&mut sim, Request::Command(a))),
            Response::Echo(_)
        ));
    }
}

#[test]
fn clock_sets_the_time_of_day() {
    let mut sim = SimRegulator::new();
    let r = Request::SetClock(Clock::new(26, 12, 8, 6, 30).unwrap());
    assert_eq!(one(&ask(&mut sim, r)), Response::Echo(r.encode()));
    sim.advance(3600); // 07:30: il sole è appena sorto
    assert!(decode_b3(&read(&mut sim, ReadKind::B3)).unwrap().charge_ca > 0);
}

#[test]
fn faults_apply_once_each() {
    let mut sim = SimRegulator::new();
    let b3 = Request::Read(ReadKind::B3);
    sim.inject(Fault::Silence);
    assert!(ask(&mut sim, b3).is_silent());
    sim.inject(Fault::BadChecksum);
    let bad = ask(&mut sim, b3);
    assert_eq!(
        FrameReader::new().push(&bad.bytes())[0],
        Event::BadChecksum { cmd: 0xB3 }
    );
    sim.inject(Fault::Split { at: 10 });
    let split = ask(&mut sim, b3);
    assert_eq!(
        (split.0.len(), split.0[0].bytes.len(), split.0[1].delay_ms),
        (2, 10, 50)
    );
    assert!(matches!(one(&split), Response::Read(ReadKind::B3, _)));
    sim.inject(Fault::Delay { ms: 4000 });
    assert_eq!(ask(&mut sim, b3).0[0].delay_ms, 4000);
    sim.inject(Fault::Garbage(vec![0xFF, 0x00, 0x17]));
    let ev = FrameReader::new().push(&ask(&mut sim, b3).bytes());
    assert!(matches!(
        ev.as_slice(),
        [
            Event::Discarded(3),
            Event::Frame(Response::Read(ReadKind::B3, _))
        ]
    ));
    assert!(matches!(
        one(&ask(&mut sim, b3)),
        Response::Read(ReadKind::B3, _)
    ));
}

#[test]
fn malformed_requests_get_no_answer() {
    let mut sim = SimRegulator::new();
    assert!(sim.respond(&[1, 0xB3, 1, 0, 0, 0, 0, 0]).is_silent()); // checksum
    assert!(sim.respond(&[1, 0xB3]).is_silent()); // corto
    let mut other = [2, 0xB3, 1, 0, 0, 0, 0, 0];
    other[7] = checksum(&other[..7]);
    assert!(sim.respond(&other).is_silent()); // altro indirizzo
}

/// Il codec lascia passare qualunque dato: un orario con byte non decimali è `EE 03`, non un parametro salvato.
#[test]
fn slot_write_with_non_digit_bytes_is_rejected() {
    let mut sim = SimRegulator::new();
    let before = sim.settings().slots[0];
    for data in [0x0000_1A00, 0x000C_0000, u32::MAX] {
        assert_eq!(
            write(&mut sim, 0x2D, WriteData::U32(data)),
            Response::Error {
                reason: crate::frame::ErrorReason::OutOfRange,
                cmd: WRITE_CMD,
                code: 0x2D
            },
            "{data:#010x}"
        );
    }
    assert_eq!(sim.settings().slots[0], before);
}

#[test]
fn charge_voltage_below_the_battery_floor_does_not_panic() {
    let mut sim = SimRegulator::new();
    write(&mut sim, 0x21, WriteData::U16(0));
    sim.advance(10);
    assert_eq!(
        decode_b3(&read(&mut sim, ReadKind::B3)).unwrap().batt_cv,
        1100
    );
}

/// Ogni scrittura con dati estremi ha una risposta e lascia il simulatore leggibile.
#[test]
fn extreme_writes_on_every_code_never_panic() {
    let mut sim = SimRegulator::new();
    for code in 0..=u8::MAX {
        for data in [0, 1, 0x0909_0909, u32::MAX] {
            let mut f = [1, WRITE_CMD, code, 0, 0, 0, 0, 0];
            f[3..7].copy_from_slice(&data.to_be_bytes());
            f[7] = checksum(&f[..7]);
            assert!(!sim.respond(&f).is_silent(), "{code:#04x} {data:#x}");
            sim.advance(1);
            decode_b2(&read(&mut sim, ReadKind::B2)).unwrap();
        }
    }
}
