//! Regolatore simulato: risponde ai frame come il vero (secondo il documento, non secondo il regolatore: be-70..be-74
//! dicono la verità). Puro: nessun I/O, il tempo avanza solo con `advance`. Il finto Elfin di rete è `mpptd sim`.

use crate::decode::{decode_b2, Settings};
use crate::frame::{checksum, Action, ReadKind, WRITE_CMD};
use crate::registry::{self, Kind};

/// Parametri iniziali: il frame `B2` letto il 2026-12-08 (docs/protocollo-ampinvt.md).
pub const B2_INITIAL: [u8; 64] = [
    0x01, 0xb2, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x04, 0x04, 0xb0, 0x05, 0xaa, 0x05, 0x64, 0x04,
    0x1a, 0x17, 0x70, 0x17, 0x70, 0x17, 0x70, 0x01, 0x00, 0x04, 0xb0, 0x06, 0x40, 0x05, 0xaa, 0x00,
    0x0c, 0x00, 0x0e, 0x00, 0x01, 0x00, 0x01, 0x01, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
    0x05, 0x00, 0x00, 0x00, 0x08, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1c,
];

const DAY_S: u64 = 86_400;
/// Corrente massima del pannello simulato (centesimi di ampere) a mezzogiorno.
const PEAK_CA: f64 = 2_500.0;
/// Consumo del carico simulato (centesimi di ampere).
const LOAD_CA: f64 = 60.0;

/// Guasto da applicare alla prossima risposta (una volta sola).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fault {
    /// Nessuna risposta.
    Silence,
    /// Ultimo byte (checksum) sbagliato.
    BadChecksum,
    /// La risposta arriva in due pezzi, spezzata dopo `at` byte, con 50 ms in mezzo.
    Split { at: usize },
    /// La risposta arriva con questo ritardo.
    Delay { ms: u64 },
    /// Byte estranei prima della risposta.
    Garbage(Vec<u8>),
    /// Comandi, scritture e `DF`: eco corretta ma nulla cambia (verifica che scopre `unverified`).
    EchoNoEffect,
}

/// Un pezzo di risposta, da inviare dopo `delay_ms` dal pezzo precedente.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    pub delay_ms: u64,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Reply(pub Vec<Chunk>);

impl Reply {
    /// Tutti i byte in fila, senza i ritardi.
    pub fn bytes(&self) -> Vec<u8> {
        self.0
            .iter()
            .flat_map(|c| c.bytes.iter().copied())
            .collect()
    }
    pub fn is_silent(&self) -> bool {
        self.0.is_empty()
    }
}

pub struct SimRegulator {
    /// Frame `B2` corrente (checksum ricalcolato a ogni lettura).
    params: [u8; 64],
    /// Secondi simulati dall'accensione; l'orario del giorno è `t % 86400`.
    t: u64,
    batt_cv: f64,
    total_wh: f64,
    today_wh: f64,
    blocked: bool,
    load_on: bool,
    faults: std::collections::VecDeque<Fault>,
}

impl Default for SimRegulator {
    fn default() -> Self {
        Self::new()
    }
}

impl SimRegulator {
    /// Parte alle 12:00 con la batteria a 12,70 V, il carico acceso e il totale del 2026-12-08.
    pub fn new() -> Self {
        Self {
            params: B2_INITIAL,
            t: 12 * 3600,
            batt_cv: 1270.0,
            total_wh: 101_886.0,
            today_wh: 0.0,
            blocked: false,
            load_on: true,
            faults: Default::default(),
        }
    }

    /// Contatore totale dell'energia, per simulare un regolatore diverso (prove d'identità).
    pub fn set_total_wh(&mut self, wh: u32) {
        self.total_wh = f64::from(wh);
    }

    pub fn inject(&mut self, f: Fault) {
        self.faults.push_back(f);
    }

    pub fn settings(&self) -> Settings {
        decode_b2(&self.with_checksum()).expect("params del simulatore sempre validi")
    }

    fn with_checksum(&self) -> [u8; 64] {
        let mut p = self.params;
        p[63] = checksum(&p[..63]);
        p
    }

    /// Irraggiamento 0..1: curva a seno fra le 7 e le 17.
    fn sun(&self) -> f64 {
        let h = (self.t % DAY_S) as f64 / 3600.0;
        if (7.0..17.0).contains(&h) {
            ((h - 7.0) / 10.0 * std::f64::consts::PI).sin()
        } else {
            0.0
        }
    }

    /// Corrente di carica in centesimi di ampere: pannello × rastremazione verso la tensione di carica.
    fn charge_ca(&self) -> f64 {
        if self.blocked {
            return 0.0;
        }
        let s = self.settings();
        let taper = ((f64::from(s.charge_cv) - self.batt_cv) / 100.0).clamp(0.0, 1.0);
        (PEAK_CA * self.sun() * taper).min(f64::from(s.max_charge_ca))
    }

    fn load_ca(&self) -> f64 {
        if self.load_on {
            LOAD_CA
        } else {
            0.0
        }
    }

    /// Fa scorrere il tempo simulato in passi da 1 s al massimo.
    pub fn advance(&mut self, mut secs: u64) {
        while secs > 0 {
            let dt = secs.min(1);
            let s = self.settings();
            let (ch, ld) = (self.charge_ca(), self.load_ca());
            // 2 cV per Ah netto: una batteria di circa 100 Ah.
            self.batt_cv = (self.batt_cv + (ch - ld) / 100.0 * dt as f64 / 3600.0 * 2.0)
                // Una D0 grezza può portare la carica sotto 11 V: `clamp` non accetta max < min.
                .clamp(1100.0, f64::from(s.charge_cv).max(1100.0));
            let wh = ch / 100.0 * self.batt_cv / 100.0 * dt as f64 / 3600.0;
            self.total_wh += wh;
            self.today_wh += wh;
            let before = self.t % DAY_S;
            self.t += dt;
            if self.t % DAY_S < before {
                self.today_wh = 0.0;
            }
            secs -= dt;
        }
    }

    /// Misure (offset 6..28 di B3), byte di carica e byte delle uscite; i byte ignoti restano a 0.
    fn realtime_bytes(&self) -> ([u8; 22], u8, u8) {
        let mut m = [0u8; 22];
        let ch = self.charge_ca();
        let pv_dv = if self.sun() > 0.0 {
            (180.0 + 80.0 * self.sun()) as u16
        } else {
            5
        };
        let ch_bits = u8::from(ch > 0.0) | u8::from(ch > 0.0) << 2 | u8::from(self.blocked) << 6;
        m[0..2].copy_from_slice(&pv_dv.to_be_bytes());
        m[2..4].copy_from_slice(&(self.batt_cv as u16).to_be_bytes());
        m[4..6].copy_from_slice(&(ch as u16).to_be_bytes());
        m[6..8].copy_from_slice(&123i16.to_be_bytes());
        m[10..12].copy_from_slice(&72i16.to_be_bytes());
        m[14..18].copy_from_slice(&(self.today_wh as u32).to_be_bytes());
        m[18..22].copy_from_slice(&(self.total_wh as u32).to_be_bytes());
        (m, ch_bits, u8::from(self.load_on) << 1)
    }

    fn read_frame(&self, kind: ReadKind) -> Vec<u8> {
        let (m, charge_bits, out_bits) = self.realtime_bytes();
        let mut f = vec![0u8; kind.response_len()];
        f[0] = 1;
        f[1] = kind.cmd();
        f[2] = 1;
        f[4] = charge_bits;
        f[5] = out_bits;
        let p = self.with_checksum();
        match kind {
            ReadKind::B3 => f[6..28].copy_from_slice(&m),
            ReadKind::B2 => f[3..63].copy_from_slice(&p[3..63]),
            ReadKind::B1 => {
                f[30..52].copy_from_slice(&m);
                f[7] = 1;
                // Impostazioni di B2 → B1: stessi spostamenti del decodificatore (+5, +7, +29).
                for (i, byte) in p.iter().enumerate().take(55).skip(3) {
                    let at = match i {
                        3..=8 => i + 5,
                        9..=22 => i + 7,
                        _ => i + 29,
                    };
                    f[at] = *byte;
                }
            }
        }
        let n = f.len();
        f[n - 1] = checksum(&f[..n - 1]);
        f
    }

    fn error_frame(reason: u8, cmd: u8, code: u8) -> Vec<u8> {
        let mut f = vec![1, 0xEE, reason, cmd, code, 0, 0, 0];
        f[7] = checksum(&f[..7]);
        f
    }

    /// Applica una scrittura `D0`: `Err(frame EE)` se il regolatore la rifiuterebbe.
    fn write_param(&mut self, req: &[u8]) -> Result<(), Vec<u8>> {
        let code = req[2];
        let Some(p) = registry::lookup_code(code) else {
            return Err(Self::error_frame(2, req[1], code));
        };
        let w = usize::from(p.width);
        let data = &req[3..7];
        let raw = &data[4 - w..];
        if p.kind == Kind::Hhmm && raw.iter().any(|d| *d > 9) {
            return Err(Self::error_frame(3, req[1], code));
        }
        let value: i64 = if p.kind == Kind::Hhmm {
            i64::from(raw[0]) * 1000
                + i64::from(raw[1]) * 100
                + i64::from(raw[2]) * 10
                + i64::from(raw[3])
        } else {
            raw.iter().fold(0i64, |a, b| a << 8 | i64::from(*b))
        };
        if value < p.min
            || value > p.max
            || (code == 0x25 && value > i64::from(self.settings().hw_max_ca))
        {
            return Err(Self::error_frame(3, req[1], code));
        }
        self.params[p.offset..p.offset + w].copy_from_slice(raw);
        Ok(())
    }

    fn handle(&mut self, req: &[u8]) -> Option<Vec<u8>> {
        if req.len() != 8 || checksum(&req[..7]) != req[7] || (req[0] != 1 && req[0] != 0) {
            return None;
        }
        let echo = || Some(req.to_vec());
        match req[1] {
            0xB1..=0xB3 if req[0] == 1 => {
                let kind = match req[1] {
                    0xB1 => ReadKind::B1,
                    0xB2 => ReadKind::B2,
                    _ => ReadKind::B3,
                };
                Some(self.read_frame(kind))
            }
            0xC0 if req[0] == 1 => match Action::from_code(req[2])? {
                Action::AllowCharge => {
                    self.blocked = false;
                    echo()
                }
                Action::BlockCharge => {
                    self.blocked = true;
                    echo()
                }
                Action::LoadOnAfterOff | Action::LoadOff => {
                    if self.settings().output_mode != 4 {
                        return Some(Self::error_frame(1, 0xC0, req[2]));
                    }
                    self.load_on = req[2] == Action::LoadOnAfterOff as u8;
                    echo()
                }
                Action::SilenceBuzzer | Action::Backlight => echo(),
            },
            c if c == WRITE_CMD && req[0] == 1 => match self.write_param(req) {
                Ok(()) => echo(),
                Err(ee) => Some(ee),
            },
            0xDF => {
                // Anno, mese, giorno in BCD non servono: conta l'ora del giorno.
                let bcd = |b: u8| u64::from(b >> 4) * 10 + u64::from(b & 0xF);
                let (h, m) = (bcd(req[5]), bcd(req[6]));
                if h > 23 || m > 59 {
                    return (req[0] == 1).then(|| Self::error_frame(3, 0xDF, 0));
                }
                self.t = self.t / DAY_S * DAY_S + h * 3600 + m * 60;
                // Indirizzo 0: per tutti, nessuna risposta.
                (req[0] == 1).then(|| req.to_vec())
            }
            _ => None,
        }
    }

    /// Risponde a una richiesta di 8 byte (indirizzo, comando, dati, checksum), applicando il prossimo guasto in coda.
    pub fn respond(&mut self, req: &[u8]) -> Reply {
        let changes = req.len() == 8 && matches!(req[1], 0xC0 | 0xDF | WRITE_CMD);
        if changes
            && req[0] == 1
            && checksum(&req[..7]) == req[7]
            && self.faults.front() == Some(&Fault::EchoNoEffect)
        {
            self.faults.pop_front();
            return Reply(vec![Chunk {
                delay_ms: 0,
                bytes: req.to_vec(),
            }]);
        }
        let Some(mut f) = self.handle(req) else {
            return Reply::default();
        };
        let chunk = |delay_ms, bytes| Chunk { delay_ms, bytes };
        match self.faults.pop_front() {
            None => Reply(vec![chunk(0, f)]),
            Some(Fault::Silence) => Reply::default(),
            Some(Fault::BadChecksum) => {
                *f.last_mut().expect("frame non vuoto") ^= 0xFF;
                Reply(vec![chunk(0, f)])
            }
            Some(Fault::Split { at }) => {
                let at = at.clamp(1, f.len() - 1);
                let tail = f.split_off(at);
                Reply(vec![chunk(0, f), chunk(50, tail)])
            }
            Some(Fault::Delay { ms }) => Reply(vec![chunk(ms, f)]),
            Some(Fault::Garbage(g)) => Reply(vec![chunk(0, g), chunk(0, f)]),
            // Su una lettura l'eco senza effetto non ha senso: risposta normale.
            Some(Fault::EchoNoEffect) => Reply(vec![chunk(0, f)]),
        }
    }
}

#[cfg(test)]
mod tests;
