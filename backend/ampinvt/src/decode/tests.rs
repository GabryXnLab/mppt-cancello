use super::*;
use crate::frame::checksum;

fn hex(s: &str) -> Vec<u8> {
    s.split_whitespace()
        .map(|b| u8::from_str_radix(b, 16).unwrap())
        .collect()
}

// Frame grezzi del 2026-12-08 17:08 (docs/protocollo-ampinvt.md §Frame grezzi).
const B3: &str = "01 b3 01 00 00 02 00 19 04 f5 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 00 00 00 00 00 00 00 00 19";
const B2: &str = "01 b2 01 01 01 01 01 01 04 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 01 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 1c";
const B1: &str = "01 b1 01 00 00 02 00 01 01 01 01 01 01 04 00 00 04 b0 05 aa 05 64 04 1a 17 70 17 70 17 70 00 18 04 f6 00 00 00 7b 00 00 00 48 00 00 00 00 00 01 00 01 8d fe 01 00 04 b0 06 40 05 aa 00 0c 00 0e 00 01 00 02 01 08 00 00 00 01 00 00 00 05 00 00 00 08 03 00 00 00 00 00 00 00 00 00 81";

#[test]
fn b3_matches_history_row_shape() {
    // Riga equivalente di history.jsonl: pv 2,5 V, batt 12,69 V, 0 A, 12,3 °C, 7,2 °C, 1 Wh, 101,886 kWh, relay 2.
    let r = decode_b3(&hex(B3)).unwrap();
    assert_eq!((r.pv_dv, r.batt_cv, r.charge_ca), (25, 1269, 0));
    assert_eq!((r.temp_int_dc, r.temp_batt_dc), (123, 72));
    assert_eq!((r.today_wh, r.total_wh), (1, 101_886));
    assert_eq!((r.alarms.0, r.charge.0, r.outputs.0), (0, 0, 2));
    assert!(r.outputs.dc_output_on() && !r.outputs.charge_relay());
    assert!(!r.charge.charging() && !r.alarms.fan_fault());
}

#[test]
fn b2_matches_documented_settings() {
    let s = decode_b2(&hex(B2)).unwrap();
    assert_eq!(
        (
            s.battery_type,
            s.recognition,
            s.battery_count,
            s.output_mode,
            s.address,
            s.baud_code
        ),
        (1, 1, 1, 1, 1, 4)
    );
    assert_eq!(
        (s.nominal_cv, s.charge_cv, s.float_cv, s.cutoff_cv),
        (1200, 1450, 1380, 1050)
    );
    assert_eq!(
        (s.hw_max_ca, s.max_charge_ca, s.working_ca),
        (6000, 6000, 6000)
    );
    assert_eq!(
        (s.reconnect_cv, s.overvoltage_cv, s.overvoltage_recover_cv),
        (1200, 1600, 1450)
    );
    assert_eq!(
        (s.dusk_on_v, s.dusk_off_v, s.delay_on_s, s.delay_off_s),
        (12, 14, 1, 1)
    );
    assert_eq!((s.model_code, s.schedule_flags), (1, 0));
    let t = |hour, minute| Time { hour, minute };
    assert_eq!(s.slots, [t(18, 0), t(1, 0), t(5, 0), t(8, 30)]);
}

#[test]
fn b1_is_b3_plus_b2_except_known_delay() {
    let full = decode_b1(&hex(B1)).unwrap();
    let b2 = decode_b2(&hex(B2)).unwrap();
    // B1 ha batteria 12,70 V e pannello 2,4 V: letto un istante prima del B3.
    assert_eq!((full.realtime.pv_dv, full.realtime.batt_cv), (24, 1270));
    assert_eq!(full.realtime.total_wh, 101_886);
    assert_eq!(full.realtime.temp_batt_dc, 72);
    // Incoerenza nota: ritardo di spegnimento 2 s in B1 e 1 s in B2.
    assert_eq!(full.settings.delay_off_s, 2);
    assert_eq!(
        Settings {
            delay_off_s: 1,
            ..full.settings
        },
        b2
    );
}

#[test]
fn bad_frames_are_rejected() {
    let mut b = hex(B3);
    assert_eq!(
        decode_b3(&b[..36]),
        Err(DecodeError::Length {
            expected: 37,
            got: 36
        })
    );
    *b.last_mut().unwrap() ^= 1;
    assert_eq!(decode_b3(&b), Err(DecodeError::Checksum));
    assert_eq!(
        decode_b3(&hex(B2)),
        Err(DecodeError::Length {
            expected: 37,
            got: 64
        })
    );
}

#[test]
fn bit_names() {
    let c = ChargeBits(0x4D);
    assert!(c.charging() && c.mppt() && c.float() && c.blocked_remotely() && !c.equalizing());
    assert!(Alarms(0x82).battery_low_cutoff() && Alarms(0x82).external_sensor_fault());
}

#[test]
fn b1_unmapped_lists_only_unread_bytes() {
    let u = b1_unmapped(&hex(B1)).unwrap();
    let offsets: Vec<usize> = u.iter().map(|x| x.0).collect();
    assert_eq!(
        offsets,
        [6, 7, 14, 15, 38, 39, 42, 43, 84, 85, 86, 87, 88, 89, 90, 91]
    );
    // Byte 7 del frame di esempio: `01`.
    assert_eq!(u[1], (7, 1));
}

/// Checksum giusto ma byte di fascia che non sono cifre: niente panico e niente orario plausibile.
#[test]
fn slot_bytes_that_are_not_digits_never_yield_a_plausible_time() {
    for bad in [[26, 0, 0, 0], [0, 12, 0, 0], [0xFF; 4]] {
        let mut f = hex(B2);
        f[39..43].copy_from_slice(&bad);
        f[63] = checksum(&f[..63]);
        let s = decode_b2(&f).unwrap();
        assert_eq!(s.slots[0].hour, u8::MAX, "{bad:?}");
        assert_eq!(s.charge_cv, 1450);
    }
    let mut f = hex(B1);
    f[80..84].copy_from_slice(&[0, 0, 200, 0]);
    f[92] = checksum(&f[..92]);
    let t = decode_b1(&f).unwrap().settings.slots[3];
    assert_eq!((t.hour, t.minute), (0, u8::MAX));
}

/// Valori fuori scala (tutti i bit a 1) passano grezzi, senza conversioni né panico.
#[test]
fn extreme_measures_are_returned_raw() {
    let mut f = vec![0xFF; 37];
    f[..3].copy_from_slice(&[1, 0xB3, 1]);
    f[36] = checksum(&f[..36]);
    let r = decode_b3(&f).unwrap();
    assert_eq!(
        (r.pv_dv, r.temp_int_dc, r.total_wh),
        (u16::MAX, -1, u32::MAX)
    );
}

#[test]
fn any_length_but_the_exact_one_is_rejected() {
    let long = [hex(B1), hex(B1)].concat();
    for n in (0..=long.len()).filter(|n| *n != 93) {
        assert!(matches!(
            decode_b1(&long[..n]),
            Err(DecodeError::Length { .. })
        ));
    }
}
