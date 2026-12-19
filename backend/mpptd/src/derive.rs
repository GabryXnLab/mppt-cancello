//! Grandezze derivate dalle letture (ARCHITETTURA §3): potenza, fase, energia del giorno nel fuso locale,
//! deriva dell'orologio del regolatore. Funzioni pure, nessun I/O.

use ampinvt::decode::Realtime;
use jiff::tz::TimeZone;
use jiff::Timestamp;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Night,
    Bulk,
    Absorb,
    Float,
    Blocked,
}

impl Phase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Night => "night",
            Self::Bulk => "bulk",
            Self::Absorb => "absorb",
            Self::Float => "float",
            Self::Blocked => "blocked",
        }
    }
}

/// Potenza di carica in watt (`cV × cA = 1e-4 W`).
pub fn power_w(rt: &Realtime) -> f64 {
    f64::from(rt.batt_cv) * f64::from(rt.charge_ca) / 10_000.0
}

/// Fase dai bit del byte 4. Ipotesi non provata: il bit «equalizzazione» è lo stato di assorbimento.
pub fn phase(rt: &Realtime) -> Phase {
    phase_of(rt.charge)
}

/// Come [`phase`], dal solo byte di carica (gli aggregati non hanno un `Realtime` intero).
pub fn phase_of(c: ampinvt::decode::ChargeBits) -> Phase {
    if c.blocked_remotely() {
        Phase::Blocked
    } else if !c.charging() {
        Phase::Night
    } else if c.float() {
        Phase::Float
    } else if c.equalizing() {
        Phase::Absorb
    } else {
        Phase::Bulk
    }
}

/// Data locale (anno, mese, giorno) di un istante.
fn local_date(tz: &TimeZone, ts: i64) -> Option<(i16, i8, i8)> {
    let d = tz.to_datetime(Timestamp::from_second(ts).ok()?);
    Some((d.year(), d.month(), d.day()))
}

/// Secondi trascorsi dalla mezzanotte locale.
fn seconds_of_day(tz: &TimeZone, ts: i64) -> Option<i64> {
    let d = tz.to_datetime(Timestamp::from_second(ts).ok()?);
    Some(i64::from(d.hour()) * 3600 + i64::from(d.minute()) * 60 + i64::from(d.second()))
}

/// Energia del giorno nostra: differenza di `total_wh` dalla mezzanotte locale, indipendente dall'orologio del
/// regolatore. All'avvio il riferimento è la prima lettura vista: l'energia prima di allora non si conosce.
pub struct DayEnergy {
    tz: TimeZone,
    day: Option<(i16, i8, i8)>,
    base_wh: u32,
    last_total: u32,
}

impl DayEnergy {
    pub fn new(tz: TimeZone) -> Self {
        Self {
            tz,
            day: None,
            base_wh: 0,
            last_total: 0,
        }
    }

    /// Energia in Wh dalla mezzanotte locale; `None` se l'istante non è rappresentabile.
    pub fn update(&mut self, ts: i64, total_wh: u32) -> Option<u32> {
        let day = local_date(&self.tz, ts)?;
        if self.day != Some(day) {
            // Primo campione del giorno: l'ultimo totale visto prima è il riferimento più vicino alla mezzanotte.
            self.base_wh = if self.day.is_some() {
                self.last_total
            } else {
                total_wh
            };
            self.day = Some(day);
        }
        self.last_total = total_wh;
        Some(total_wh.saturating_sub(self.base_wh))
    }
}

/// Deriva dell'orologio del regolatore, stimata dall'istante in cui `today_wh` si azzera.
pub struct ClockDrift {
    tz: TimeZone,
    last_today: Option<u32>,
}

impl ClockDrift {
    pub fn new(tz: TimeZone) -> Self {
        Self {
            tz,
            last_today: None,
        }
    }

    /// Secondi di scarto (orologio del regolatore − reale, negativo = in ritardo) se questa lettura vede un
    /// azzeramento. L'errore è al più un intervallo di polling.
    pub fn observe(&mut self, ts: i64, today_wh: u32) -> Option<i64> {
        let reset = matches!(self.last_today, Some(prev) if prev > 0 && today_wh < prev);
        self.last_today = Some(today_wh);
        if !reset {
            return None;
        }
        let mut s = seconds_of_day(&self.tz, ts)?;
        if s > 12 * 3600 {
            s -= 24 * 3600;
        }
        Some(-s)
    }
}

#[cfg(test)]
mod tests;
