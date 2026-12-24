use super::*;

fn hex(s: &str) -> Vec<u8> {
    s.split_whitespace()
        .map(|b| u8::from_str_radix(b, 16).unwrap())
        .collect()
}

// Frame grezzi del 2026-12-08 17:08 (docs/protocollo-ampinvt.md).
const B3: &str = "01 b3 01 00 00 02 00 19 04 f5 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 00 00 00 00 00 00 00 00 19";
const B2: &str = "01 b2 01 01 01 01 01 01 04 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 01 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 1c";
const B1: &str = "01 b1 01 00 00 02 00 01 01 01 01 01 01 04 00 00 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 00 18 04 f6 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 02 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 81";

fn only_frame(events: Vec<Event>) -> Response {
    match events.as_slice() {
        [Event::Frame(r)] => r.clone(),
        e => panic!("atteso un solo frame, visto {e:?}"),
    }
}

#[test]
fn read_requests_match_documented_bytes() {
    assert_eq!(
        Request::Read(ReadKind::B3).encode(),
        [0x01, 0xB3, 0x01, 0, 0, 0, 0, 0xB5]
    );
    assert_eq!(
        Request::Read(ReadKind::B2).encode(),
        [0x01, 0xB2, 0x01, 0, 0, 0, 0, 0xB4]
    );
    assert_eq!(
        Request::Read(ReadKind::B1).encode(),
        [0x01, 0xB1, 0x01, 0, 0, 0, 0, 0xB3]
    );
}

#[test]
fn fixtures_have_documented_lengths_and_parse() {
    for (s, kind) in [(B3, ReadKind::B3), (B2, ReadKind::B2), (B1, ReadKind::B1)] {
        let bytes = hex(s);
        assert_eq!(bytes.len(), kind.response_len());
        let r = only_frame(FrameReader::new().push(&bytes));
        assert_eq!(r, Response::Read(kind, bytes));
    }
}

#[test]
fn command_and_write_encoding() {
    assert_eq!(
        Request::Command(Action::Backlight).encode(),
        [1, 0xC0, 6, 0, 0, 0, 0, 0xC7]
    );
    let w = Write::new(0x25, WriteData::U16(0x1770)).unwrap();
    let f = Request::Write(w).encode();
    assert_eq!(&f[..7], &[1, WRITE_CMD, 0x25, 0, 0, 0x17, 0x70]);
    assert_eq!(f[7], checksum(&f[..7]));
    let w4 = Write::new(0x2D, WriteData::U32(0x0108_0003)).unwrap();
    assert_eq!(&Request::Write(w4).encode()[2..7], &[0x2D, 1, 8, 0, 3]);
    let w1 = Write::new(0x0C, WriteData::U8(2)).unwrap();
    assert_eq!(&Request::Write(w1).encode()[2..7], &[0x0C, 0, 0, 0, 2]);
}

#[test]
fn clock_is_bcd() {
    let c = Clock::new(26, 12, 8, 17, 8).unwrap();
    let f = Request::SetClock(c).encode();
    assert_eq!(&f[..7], &[1, 0xDF, 0x26, 0x12, 0x08, 0x17, 0x08]);
    assert!(Clock::new(26, 13, 1, 0, 0).is_err());
    assert!(Clock::new(26, 1, 1, 24, 0).is_err());
}

#[test]
fn forbidden_things_cannot_be_built() {
    assert_eq!(
        Write::new(0x0A, WriteData::U16(2400)),
        Err(BuildError::ForbiddenParam(0x0A))
    );
    assert_eq!(
        Write::new(0x11, WriteData::U8(1)),
        Err(BuildError::ForbiddenParam(0x11))
    );
    assert_eq!(
        Write::new(0x77, WriteData::U8(1)),
        Err(BuildError::UnknownParam(0x77))
    );
    let with_sum = |mut f: [u8; 8]| {
        f[7] = checksum(&f[..7]);
        f
    };
    // DE (velocità seriale), D0/DB con 0A e 11, indirizzo 2 o 0, EE, checksum errato, lunghezza errata.
    assert!(matches!(
        Raw::new(&with_sum([1, 0xDE, 0x42, 4, 0, 0, 0, 0])),
        Err(BuildError::RawForbidden(_))
    ));
    assert!(matches!(
        Raw::new(&with_sum([1, 0xD0, 0x0A, 0, 0, 0, 0, 0])),
        Err(BuildError::RawForbidden(_))
    ));
    assert!(matches!(
        Raw::new(&with_sum([1, 0xDB, 0x11, 0, 0, 0, 0, 0])),
        Err(BuildError::RawForbidden(_))
    ));
    assert!(matches!(
        Raw::new(&with_sum([1, 0xEE, 0, 0, 0, 0, 0, 0])),
        Err(BuildError::RawForbidden(_))
    ));
    assert_eq!(
        Raw::new(&with_sum([2, 0xC0, 6, 0, 0, 0, 0, 0])),
        Err(BuildError::RawAddress(2))
    );
    assert_eq!(
        Raw::new(&with_sum([0, 0xDF, 0, 0, 0, 0, 0, 0])),
        Err(BuildError::RawAddress(0))
    );
    assert_eq!(
        Raw::new(&[1, 0xC0, 6, 0, 0, 0, 0, 0]),
        Err(BuildError::RawChecksum)
    );
    assert_eq!(Raw::new(&[1, 0xC0]), Err(BuildError::RawLength(2)));
    assert!(Raw::new(&with_sum([1, 0xC0, 6, 0, 0, 0, 0, 0])).is_ok());
}

#[test]
fn echo_and_error_frames() {
    let echo = Request::Command(Action::Backlight).encode();
    assert_eq!(
        only_frame(FrameReader::new().push(&echo)),
        Response::Echo(echo)
    );
    let mut ee = [1, 0xEE, 3, 0xD0, 0x21, 0, 0, 0];
    ee[7] = checksum(&ee[..7]);
    assert_eq!(
        only_frame(FrameReader::new().push(&ee)),
        Response::Error {
            reason: ErrorReason::OutOfRange,
            cmd: 0xD0,
            code: 0x21
        }
    );
}

#[test]
fn split_frames_are_reassembled() {
    let bytes = hex(B3);
    let mut r = FrameReader::new();
    let mut seen = Vec::new();
    for chunk in bytes.chunks(5) {
        seen.extend(r.push(chunk));
    }
    assert_eq!(
        seen,
        vec![Event::Frame(Response::Read(ReadKind::B3, bytes))]
    );
}

#[test]
fn garbage_before_and_between_frames_is_skipped() {
    let b3 = hex(B3);
    let mut data = vec![0x00, 0xFF, 0x13];
    data.extend(&b3);
    data.extend([0x55, 0x01]); // il 01 isolato non è un frame: scartato con il byte prima
    data.extend(&b3);
    let ev = FrameReader::new().push(&data);
    assert_eq!(
        ev,
        vec![
            Event::Discarded(3),
            Event::Frame(Response::Read(ReadKind::B3, b3.clone())),
            Event::Discarded(2),
            Event::Frame(Response::Read(ReadKind::B3, b3)),
        ]
    );
}

#[test]
fn bad_checksum_resyncs_on_following_frame() {
    let mut bad = hex(B3);
    *bad.last_mut().unwrap() ^= 0xFF;
    let good = hex(B3);
    let mut data = bad;
    data.extend(&good);
    let ev = FrameReader::new().push(&data);
    assert_eq!(ev.first(), Some(&Event::BadChecksum { cmd: 0xB3 }));
    assert_eq!(
        ev.last(),
        Some(&Event::Frame(Response::Read(ReadKind::B3, good)))
    );
}

#[test]
fn clear_drops_partial_frame() {
    let mut r = FrameReader::new();
    assert!(r.push(&hex(B2)[..20]).is_empty());
    r.clear();
    let echo = Request::Command(Action::SilenceBuzzer).encode();
    assert_eq!(only_frame(r.push(&echo)), Response::Echo(echo));
}

/// I soli frame emessi da una sequenza di pezzi.
fn frames<'a>(chunks: impl IntoIterator<Item = &'a [u8]>) -> Vec<Response> {
    let mut r = FrameReader::new();
    chunks
        .into_iter()
        .flat_map(|c| r.push(c))
        .filter_map(|e| match e {
            Event::Frame(f) => Some(f),
            _ => None,
        })
        .collect()
}

#[test]
fn any_split_point_gives_the_same_frame() {
    for (s, kind) in [(B3, ReadKind::B3), (B2, ReadKind::B2), (B1, ReadKind::B1)] {
        let b = hex(s);
        let want = vec![Response::Read(kind, b.clone())];
        for at in 0..=b.len() {
            assert_eq!(frames([&b[..at], &b[at..]]), want, "{kind:?} {at}");
        }
        assert_eq!(frames(b.chunks(1)), want);
    }
}

#[test]
fn truncated_frame_never_reads_and_the_next_one_survives() {
    let good = hex(B3);
    for n in 1..good.len() {
        let data = [&good[..n], &good, &good].concat();
        let want = Response::Read(ReadKind::B3, good.clone());
        assert_eq!(frames([&data[..]]), vec![want.clone(), want], "{n}");
    }
}

#[test]
fn corrupting_any_byte_never_yields_a_different_frame() {
    let good = hex(B3);
    let want = Response::Read(ReadKind::B3, good.clone());
    for at in 0..good.len() {
        for flip in [0x01, 0x02, 0x80, 0xFF] {
            let mut data = good.clone();
            data[at] ^= flip;
            // Tre frame buoni: bastano anche se il byte corrotto annuncia un B1 da 93 byte.
            for _ in 0..3 {
                data.extend(&good);
            }
            let seen = frames([&data[..]]);
            assert_eq!(seen, vec![want.clone(); 3], "byte {at} ^ {flip:#x}");
        }
    }
}

/// Limite noto: un falso inizio più lungo trattiene la risposta finché non arrivano altri byte
/// (il bus pulisce il lettore a ogni richiesta, quindi costa al più un timeout).
#[test]
fn false_longer_start_delays_but_does_not_lose_the_frame() {
    let good = hex(B3);
    let want = Response::Read(ReadKind::B3, good.clone());
    let mut r = FrameReader::new();
    assert_eq!(r.push(&[1, 0xB1]), vec![]);
    assert_eq!(r.push(&good), vec![]);
    let later = [&good[..], &good].concat();
    let seen: Vec<_> = r
        .push(&later)
        .into_iter()
        .filter(|e| matches!(e, Event::Frame(_)))
        .collect();
    assert_eq!(seen, vec![Event::Frame(want); 3]);
}
