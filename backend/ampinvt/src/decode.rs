//! Decodifica di `B3` (tempo reale), `B2` (impostazioni) e `B1` (entrambi) in struct con le unità intere del frame.
//! Nessuna conversione in virgola mobile: la scala è nel nome del campo (`_cv` centesimi di volt, `_dv` decimi, ...).
//! Mappe dei byte: docs/protocollo-ampinvt.md §Mappa di `B3`, §Mappa di `B2`.

use crate::frame::{checksum, ReadKind};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    Length { expected: usize, got: usize },
    Header,
    Checksum,
}

impl std::fmt::Display for DecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Length { expected, got } => write!(f, "frame di {got} byte invece di {expected}"),
            Self::Header => write!(f, "intestazione diversa da `01 <cmd> 01`"),
            Self::Checksum => write!(f, "checksum errato"),
        }
    }
}

impl std::error::Error for DecodeError {}

fn check(kind: ReadKind, f: &[u8]) -> Result<(), DecodeError> {
    let n = kind.response_len();
    if f.len() != n {
        return Err(DecodeError::Length {
            expected: n,
            got: f.len(),
        });
    }
    if f[0] != 1 || f[1] != kind.cmd() || f[2] != 1 {
        return Err(DecodeError::Header);
    }
    if checksum(&f[..n - 1]) != f[n - 1] {
        return Err(DecodeError::Checksum);
    }
    Ok(())
}

fn u16_at(f: &[u8], i: usize) -> u16 {
    u16::from_be_bytes([f[i], f[i + 1]])
}
fn i16_at(f: &[u8], i: usize) -> i16 {
    i16::from_be_bytes([f[i], f[i + 1]])
}
fn u32_at(f: &[u8], i: usize) -> u32 {
    u32::from_be_bytes([f[i], f[i + 1], f[i + 2], f[i + 3]])
}

/// Byte 3: allarmi.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Alarms(pub u8);
/// Byte 4: stato di carica.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChargeBits(pub u8);
/// Byte 5: uscite.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputBits(pub u8);

impl Alarms {
    pub fn battery_not_recognized(self) -> bool {
        self.0 & 1 != 0
    }
    pub fn battery_low_cutoff(self) -> bool {
        self.0 & 2 != 0
    }
    pub fn fan_fault(self) -> bool {
        self.0 & 4 != 0
    }
    pub fn over_temperature(self) -> bool {
        self.0 & 8 != 0
    }
    pub fn output_short_or_overcurrent(self) -> bool {
        self.0 & 0x10 != 0
    }
    pub fn internal_sensor_fault(self) -> bool {
        self.0 & 0x60 != 0
    }
    pub fn external_sensor_fault(self) -> bool {
        self.0 & 0x80 != 0
    }
}

impl ChargeBits {
    pub fn charging(self) -> bool {
        self.0 & 1 != 0
    }
    pub fn equalizing(self) -> bool {
        self.0 & 2 != 0
    }
    pub fn mppt(self) -> bool {
        self.0 & 4 != 0
    }
    pub fn float(self) -> bool {
        self.0 & 8 != 0
    }
    pub fn current_limited(self) -> bool {
        self.0 & 0x10 != 0
    }
    pub fn temperature_derating(self) -> bool {
        self.0 & 0x20 != 0
    }
    pub fn blocked_remotely(self) -> bool {
        self.0 & 0x40 != 0
    }
    pub fn pv_overvoltage(self) -> bool {
        self.0 & 0x80 != 0
    }
}

impl OutputBits {
    pub fn charge_relay(self) -> bool {
        self.0 & 1 != 0
    }
    /// Uscita DC (carico) accesa: `02` letto finora con la spia DC LOAD accesa; significato da confermare sul posto (be-74).
    pub fn dc_output_on(self) -> bool {
        self.0 & 2 != 0
    }
    pub fn fan(self) -> bool {
        self.0 & 4 != 0
    }
    pub fn overcharge_protection(self) -> bool {
        self.0 & 0x10 != 0
    }
    pub fn overvoltage_protection(self) -> bool {
        self.0 & 0x20 != 0
    }
}

/// Tempo reale (`B3`; `B1` ne contiene le stesse misure).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Realtime {
    pub alarms: Alarms,
    pub charge: ChargeBits,
    pub outputs: OutputBits,
    /// Tensione del pannello, decimi di volt.
    pub pv_dv: u16,
    /// Tensione della batteria, centesimi di volt.
    pub batt_cv: u16,
    /// Corrente di carica, centesimi di ampere.
    pub charge_ca: u16,
    /// Temperatura interna, decimi di °C.
    pub temp_int_dc: i16,
    /// Temperatura della batteria, decimi di °C.
    pub temp_batt_dc: i16,
    pub today_wh: u32,
    pub total_wh: u32,
}

impl Realtime {
    /// `base`: offset del blocco misure (B3: 0, B1: 24).
    fn from_frame(f: &[u8], base: usize) -> Self {
        Self {
            alarms: Alarms(f[3]),
            charge: ChargeBits(f[4]),
            outputs: OutputBits(f[5]),
            pv_dv: u16_at(f, base + 6),
            batt_cv: u16_at(f, base + 8),
            charge_ca: u16_at(f, base + 10),
            temp_int_dc: i16_at(f, base + 12),
            temp_batt_dc: i16_at(f, base + 16),
            today_wh: u32_at(f, base + 20),
            total_wh: u32_at(f, base + 24),
        }
    }
}

pub fn decode_b3(f: &[u8]) -> Result<Realtime, DecodeError> {
    check(ReadKind::B3, f)?;
    Ok(Realtime::from_frame(f, 0))
}

/// Fascia oraria: ora e minuto da quattro cifre, una per byte.
/// Se un byte non è una cifra (0-9) il campo vale `u8::MAX`: mai un orario plausibile inventato.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Time {
    pub hour: u8,
    pub minute: u8,
}

impl Time {
    fn from_digits(d: &[u8]) -> Self {
        let two = |t: u8, u: u8| {
            if t > 9 || u > 9 {
                u8::MAX
            } else {
                t * 10 + u
            }
        };
        Self {
            hour: two(d[0], d[1]),
            minute: two(d[2], d[3]),
        }
    }
}

/// Impostazioni (`B2`; `B1` le contiene con altri offset).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Settings {
    /// 0 senza manutenzione, 1 gel, 2 liquida, 3 litio.
    pub battery_type: u8,
    /// 0 riconoscimento automatico, 1 tensione impostata a mano.
    pub recognition: u8,
    pub battery_count: u8,
    /// 0 spenta, 1 automatica, 2 a orario, 3 crepuscolare, 4 remota.
    pub output_mode: u8,
    pub address: u8,
    /// 1=1200 2=2400 3=4800 4=9600.
    pub baud_code: u8,
    pub nominal_cv: u16,
    pub charge_cv: u16,
    pub float_cv: u16,
    pub cutoff_cv: u16,
    pub hw_max_ca: u16,
    pub max_charge_ca: u16,
    pub working_ca: u16,
    pub model_code: u8,
    /// bit0 fascia 1, bit1 fascia 2.
    pub schedule_flags: u8,
    pub reconnect_cv: u16,
    pub overvoltage_cv: u16,
    pub overvoltage_recover_cv: u16,
    pub dusk_on_v: u16,
    pub dusk_off_v: u16,
    pub delay_on_s: u16,
    pub delay_off_s: u16,
    /// Accensione e spegnimento delle fasce 1 e 2, in quest'ordine.
    pub slots: [Time; 4],
}

impl Settings {
    /// `at(i)`: indice del frame per l'offset `i` di `B2`.
    fn from_frame(f: &[u8], at: impl Fn(usize) -> usize) -> Self {
        let b = |i: usize| f[at(i)];
        let w = |i: usize| u16_at(f, at(i));
        let slot = |i: usize| Time::from_digits(&f[at(i)..at(i) + 4]);
        Self {
            battery_type: b(3),
            recognition: b(4),
            battery_count: b(5),
            output_mode: b(6),
            address: b(7),
            baud_code: b(8),
            nominal_cv: w(9),
            charge_cv: w(11),
            float_cv: w(13),
            cutoff_cv: w(15),
            hw_max_ca: w(17),
            max_charge_ca: w(19),
            working_ca: w(21),
            model_code: b(23),
            schedule_flags: b(24),
            reconnect_cv: w(25),
            overvoltage_cv: w(27),
            overvoltage_recover_cv: w(29),
            dusk_on_v: w(31),
            dusk_off_v: w(33),
            delay_on_s: w(35),
            delay_off_s: w(37),
            slots: [slot(39), slot(43), slot(47), slot(51)],
        }
    }
}

pub fn decode_b2(f: &[u8]) -> Result<Settings, DecodeError> {
    check(ReadKind::B2, f)?;
    Ok(Settings::from_frame(f, |i| i))
}

/// `B1`: tempo reale e impostazioni. Gli offset delle impostazioni sono quelli di `B2` più 5 (3-8), 7 (9-22), 29 (23-54).
/// Il ritardo di spegnimento in `B1` può differire da quello di `B2` (1 s contro 2 s il 2026-12-08, causa ignota).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Full {
    pub realtime: Realtime,
    pub settings: Settings,
}

pub fn decode_b1(f: &[u8]) -> Result<Full, DecodeError> {
    check(ReadKind::B1, f)?;
    let at = |i: usize| match i {
        0..=8 => i + 5,
        9..=22 => i + 7,
        _ => i + 29,
    };
    Ok(Full {
        realtime: Realtime::from_frame(f, 24),
        settings: Settings::from_frame(f, at),
    })
}

/// Byte di `B1` che né `decode_b1` né l'intestazione (0-2) né il checksum (ultimo) leggono: `(offset, valore)`.
/// Il PDF (serie A) li chiama stato 6-7, 14-15 e una coda 84-91: significato ignoto, si espongono grezzi.
pub fn b1_unmapped(f: &[u8]) -> Result<Vec<(usize, u8)>, DecodeError> {
    check(ReadKind::B1, f)?;
    const KNOWN: [(usize, usize); 7] = [
        (0, 5),
        (8, 13),
        (16, 29),
        (30, 37),
        (40, 41),
        (44, 83),
        (92, 92),
    ];
    Ok(f.iter()
        .copied()
        .enumerate()
        .filter(|(i, _)| !KNOWN.iter().any(|(a, b)| (a..=b).contains(&i)))
        .collect())
}

#[cfg(test)]
mod tests;
