//! Codec dei frame AMPINVT: richieste che non possono rappresentare i comandi vietati e lettore a flusso.
//!
//! Il codice del comando di scrittura dei parametri sta in un punto solo, [`WRITE_CMD`]: il PDF dice `D0`,
//! due issue di terze parti `DB` (docs/protocollo-ampinvt.md §Fonte delle scritture). Si cambia qui e basta.

use crate::ADDRESS;

/// Comando di scrittura dei parametri (`D0` secondo il PDF; `DB` è un'ipotesi non provata).
pub const WRITE_CMD: u8 = 0xD0;
/// Comandi che compaiono solo come richiesta di scrittura e mai come risposta valida a una lettura.
const CMD_CONTROL: u8 = 0xC0;
const CMD_CLOCK: u8 = 0xDF;
const CMD_BAUD: u8 = 0xDE;
const CMD_ERROR: u8 = 0xEE;

/// Lunghezze dei frame di lettura (richiesta di 8 byte, risposta di questa lunghezza).
const LEN_B1: usize = 93;
const LEN_B2: usize = 64;
const LEN_B3: usize = 37;
const LEN_SHORT: usize = 8;
/// Oltre questa quantità di byte non consumati il lettore scarta il resto (buffer ≤ 4 KiB, ARCHITETTURA §2).
const MAX_BUFFER: usize = 4096;

/// Codici parametro che l'API non scrive mai: `0A` tensione nominale, `11` codice modello.
const FORBIDDEN_PARAMS: [u8; 2] = [0x0A, 0x11];

/// Somma dei byte & 0xFF.
pub fn checksum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |a, b| a.wrapping_add(*b))
}

/// `b` = byte 2..=6 del frame.
fn frame8(cmd: u8, b: [u8; 5]) -> [u8; 8] {
    let mut f = [ADDRESS, cmd, b[0], b[1], b[2], b[3], b[4], 0];
    f[7] = checksum(&f[..7]);
    f
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadKind {
    /// 93 byte: tempo reale più impostazioni.
    B1,
    /// 64 byte: impostazioni.
    B2,
    /// 37 byte: tempo reale.
    B3,
}

impl ReadKind {
    pub fn cmd(self) -> u8 {
        match self {
            Self::B1 => 0xB1,
            Self::B2 => 0xB2,
            Self::B3 => 0xB3,
        }
    }
    pub fn response_len(self) -> usize {
        match self {
            Self::B1 => LEN_B1,
            Self::B2 => LEN_B2,
            Self::B3 => LEN_B3,
        }
    }
}

/// Azioni immediate `C0` (byte 2, `01..=06`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    AllowCharge = 1,
    BlockCharge = 2,
    LoadOnAfterOff = 3,
    LoadOff = 4,
    SilenceBuzzer = 5,
    Backlight = 6,
}

impl Action {
    pub fn from_code(code: u8) -> Option<Self> {
        Some(match code {
            1 => Self::AllowCharge,
            2 => Self::BlockCharge,
            3 => Self::LoadOnAfterOff,
            4 => Self::LoadOff,
            5 => Self::SilenceBuzzer,
            6 => Self::Backlight,
            _ => return None,
        })
    }
}

/// Dato di una scrittura: 1, 2 o 4 byte big-endian, nei byte `d4`, `d3-d4`, `d1-d4` del frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteData {
    U8(u8),
    U16(u16),
    U32(u32),
}

/// Scrittura di un parametro: il codice è validato alla costruzione.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Write {
    code: u8,
    data: WriteData,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildError {
    ForbiddenParam(u8),
    UnknownParam(u8),
    BadClock(&'static str),
    RawLength(usize),
    RawChecksum,
    RawAddress(u8),
    RawForbidden(&'static str),
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ForbiddenParam(c) => write!(
                f,
                "parametro {c:#04x} vietato (tensione nominale o codice modello)"
            ),
            Self::UnknownParam(c) => write!(f, "parametro {c:#04x} non scrivibile"),
            Self::BadClock(w) => write!(f, "orologio fuori limite: {w}"),
            Self::RawLength(n) => write!(f, "frame grezzo di {n} byte invece di 8"),
            Self::RawChecksum => write!(f, "checksum del frame grezzo errato"),
            Self::RawAddress(a) => write!(f, "indirizzo {a:#04x} non ammesso (solo 1)"),
            Self::RawForbidden(w) => write!(f, "frame grezzo vietato: {w}"),
        }
    }
}

impl std::error::Error for BuildError {}

/// Codici parametro scrivibili dal PDF (§E): `09`, `0C`, `12`, `21..=30`.
fn writable_param(code: u8) -> bool {
    matches!(code, 0x09 | 0x0C | 0x12 | 0x21..=0x30)
}

impl Write {
    pub fn new(code: u8, data: WriteData) -> Result<Self, BuildError> {
        if FORBIDDEN_PARAMS.contains(&code) {
            return Err(BuildError::ForbiddenParam(code));
        }
        if !writable_param(code) {
            return Err(BuildError::UnknownParam(code));
        }
        Ok(Self { code, data })
    }
    pub fn code(&self) -> u8 {
        self.code
    }
}

/// Orologio del regolatore: ogni campo in cifre decimali, codificato una per nibble (BCD).
/// Che mese, giorno, ora e minuto siano BCD come l'anno è un'ipotesi del PDF non provata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Clock {
    year: u8,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
}

impl Clock {
    /// `year` è l'anno a due cifre (26 = 2026).
    pub fn new(year: u8, month: u8, day: u8, hour: u8, minute: u8) -> Result<Self, BuildError> {
        if year > 99 {
            return Err(BuildError::BadClock("anno"));
        }
        if !(1..=12).contains(&month) {
            return Err(BuildError::BadClock("mese"));
        }
        if !(1..=31).contains(&day) {
            return Err(BuildError::BadClock("giorno"));
        }
        if hour > 23 {
            return Err(BuildError::BadClock("ora"));
        }
        if minute > 59 {
            return Err(BuildError::BadClock("minuto"));
        }
        Ok(Self {
            year,
            month,
            day,
            hour,
            minute,
        })
    }
}

fn bcd(v: u8) -> u8 {
    (v / 10) << 4 | (v % 10)
}

/// Frame grezzo già controllato: 8 byte, indirizzo 1, checksum giusto, nessun comando vietato.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Raw([u8; 8]);

impl Raw {
    pub fn new(bytes: &[u8]) -> Result<Self, BuildError> {
        let b: [u8; 8] = bytes
            .try_into()
            .map_err(|_| BuildError::RawLength(bytes.len()))?;
        if b[0] != ADDRESS {
            return Err(BuildError::RawAddress(b[0]));
        }
        if checksum(&b[..7]) != b[7] {
            return Err(BuildError::RawChecksum);
        }
        match b[1] {
            CMD_BAUD => return Err(BuildError::RawForbidden("DE cambia la velocità seriale")),
            CMD_ERROR => return Err(BuildError::RawForbidden("EE è solo una risposta")),
            0xD0 | 0xDB if FORBIDDEN_PARAMS.contains(&b[2]) => {
                return Err(BuildError::RawForbidden("parametro vietato"));
            }
            _ => {}
        }
        Ok(Self(b))
    }
}

/// Una richiesta al regolatore. Non esiste una variante per `DE`, per i parametri `0A`/`11` o per indirizzi ≠ 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Request {
    Read(ReadKind),
    Command(Action),
    Write(Write),
    SetClock(Clock),
    Raw(Raw),
}

impl Request {
    pub fn encode(&self) -> [u8; 8] {
        match self {
            Self::Read(k) => frame8(k.cmd(), [1, 0, 0, 0, 0]),
            Self::Command(a) => frame8(CMD_CONTROL, [*a as u8, 0, 0, 0, 0]),
            Self::Write(w) => {
                let d = match w.data {
                    WriteData::U8(v) => [0, 0, 0, v],
                    WriteData::U16(v) => {
                        let b = v.to_be_bytes();
                        [0, 0, b[0], b[1]]
                    }
                    WriteData::U32(v) => v.to_be_bytes(),
                };
                frame8(WRITE_CMD, [w.code, d[0], d[1], d[2], d[3]])
            }
            Self::SetClock(c) => frame8(
                CMD_CLOCK,
                [
                    bcd(c.year),
                    bcd(c.month),
                    bcd(c.day),
                    bcd(c.hour),
                    bcd(c.minute),
                ],
            ),
            Self::Raw(r) => r.0,
        }
    }

    /// Lunghezza della risposta corretta (le scritture rispondono con l'eco di 8 byte).
    pub fn response_len(&self) -> usize {
        match self {
            Self::Read(k) => k.response_len(),
            _ => LEN_SHORT,
        }
    }
}

/// Motivo di un frame `EE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorReason {
    /// `01`: lo stato attuale non consente l'operazione.
    State,
    /// `02`: parametro non riconosciuto.
    UnknownParam,
    /// `03`: dato fuori limite.
    OutOfRange,
    Other(u8),
}

/// Un frame ricevuto e valido (checksum controllato).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Response {
    /// Lettura `B1`/`B2`/`B3`: il frame intero, con intestazione e checksum.
    Read(ReadKind, Vec<u8>),
    /// Eco di 8 byte (`C0`, scritture, `DF`).
    Echo([u8; 8]),
    /// `EE`: errore con comando e codice che l'hanno causato.
    Error {
        reason: ErrorReason,
        cmd: u8,
        code: u8,
    },
}

/// Ciò che il lettore ha visto, in ordine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Frame(Response),
    /// Frame completo con checksum errato (si riparte dal byte dopo l'indirizzo).
    BadChecksum {
        cmd: u8,
    },
    /// Byte estranei scartati prima di un inizio frame plausibile.
    Discarded(usize),
}

fn frame_len(cmd: u8) -> Option<usize> {
    Some(match cmd {
        0xB1 => LEN_B1,
        0xB2 => LEN_B2,
        0xB3 => LEN_B3,
        CMD_CONTROL | CMD_CLOCK | CMD_ERROR | 0xD0 | 0xDB => LEN_SHORT,
        _ => return None,
    })
}

/// Lettore a flusso: accumula byte (anche spezzati) e restituisce i frame completi.
/// Una risincronizzazione cerca il prossimo `01 <comando noto>`; sul checksum errato scarta un byte e riprova.
#[derive(Debug, Default)]
pub struct FrameReader {
    buf: Vec<u8>,
}

impl FrameReader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Dimentica i byte parziali (il bus lo chiama dopo un timeout).
    pub fn clear(&mut self) {
        self.buf.clear();
    }

    pub fn push(&mut self, data: &[u8]) -> Vec<Event> {
        self.buf.extend_from_slice(data);
        let mut out = Vec::new();
        loop {
            // Primo indice con un inizio frame plausibile; un `01` finale resta in attesa del byte seguente.
            let start = (0..self.buf.len()).find(|&i| {
                self.buf[i] == ADDRESS
                    && self.buf.get(i + 1).is_none_or(|c| frame_len(*c).is_some())
            });
            let Some(i) = start else {
                if !self.buf.is_empty() {
                    out.push(Event::Discarded(self.buf.len()));
                    self.buf.clear();
                }
                break;
            };
            if i > 0 {
                out.push(Event::Discarded(i));
                self.buf.drain(..i);
            }
            if self.buf.len() < 2 {
                break;
            }
            let len = frame_len(self.buf[1]).expect("controllato sopra");
            if self.buf.len() < len {
                if self.buf.len() > MAX_BUFFER {
                    out.push(Event::Discarded(self.buf.len()));
                    self.buf.clear();
                }
                break;
            }
            if checksum(&self.buf[..len - 1]) != self.buf[len - 1] {
                out.push(Event::BadChecksum { cmd: self.buf[1] });
                self.buf.drain(..1);
                continue;
            }
            let frame: Vec<u8> = self.buf.drain(..len).collect();
            out.push(Event::Frame(parse(frame)));
        }
        out
    }
}

fn parse(f: Vec<u8>) -> Response {
    match f[1] {
        0xB1 => Response::Read(ReadKind::B1, f),
        0xB2 => Response::Read(ReadKind::B2, f),
        0xB3 => Response::Read(ReadKind::B3, f),
        CMD_ERROR => Response::Error {
            reason: match f[2] {
                1 => ErrorReason::State,
                2 => ErrorReason::UnknownParam,
                3 => ErrorReason::OutOfRange,
                o => ErrorReason::Other(o),
            },
            cmd: f[3],
            code: f[4],
        },
        _ => Response::Echo(f.try_into().expect("lunghezza 8")),
    }
}

#[cfg(test)]
mod tests;
