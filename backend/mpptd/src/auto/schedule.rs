//! Cron a cinque campi (minuto, ora, giorno del mese, mese, giorno della settimana 0-6 da domenica) nel fuso `tz`.
//! Sintassi: `*`, numeri, liste `a,b`, intervalli `a-b`, passi `*/n` e `a-b/n`. Come in cron, se giorno del mese e
//! giorno della settimana sono entrambi ristretti basta uno dei due.

use jiff::tz::TimeZone;
use jiff::Timestamp;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cron {
    min: u64,
    hour: u32,
    dom: u32,
    mon: u16,
    dow: u8,
    dom_any: bool,
    dow_any: bool,
}

fn field(s: &str, lo: u32, hi: u32) -> Result<(u64, bool), String> {
    let mut bits = 0u64;
    for part in s.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, n)) => (
                r,
                n.parse::<u32>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or(format!("passo `{n}`"))?,
            ),
            None => (part, 1),
        };
        let (a, b) = if range == "*" {
            (lo, hi)
        } else if let Some((a, b)) = range.split_once('-') {
            let p = |x: &str| x.parse::<u32>().map_err(|_| format!("valore `{x}`"));
            (p(a)?, p(b)?)
        } else {
            let v = range
                .parse::<u32>()
                .map_err(|_| format!("valore `{range}`"))?;
            (v, if step > 1 { hi } else { v })
        };
        if a < lo || b > hi || a > b {
            return Err(format!("`{part}` fuori da {lo}-{hi}"));
        }
        for v in (a..=b).step_by(step as usize) {
            bits |= 1 << v;
        }
    }
    Ok((bits, s == "*"))
}

impl Cron {
    pub fn parse(expr: &str) -> Result<Self, String> {
        let f: Vec<&str> = expr.split_whitespace().collect();
        let [mi, h, dom, mon, dow] = f[..] else {
            return Err("servono 5 campi: minuto ora giorno mese giorno-della-settimana".into());
        };
        let (min, _) = field(mi, 0, 59)?;
        let (hour, _) = field(h, 0, 23)?;
        let (dom_b, dom_any) = field(dom, 1, 31)?;
        let (mon_b, _) = field(mon, 1, 12)?;
        let (dow_b, dow_any) = field(dow, 0, 7)?;
        // 7 = domenica come 0
        let dow_b = (dow_b | (dow_b >> 7)) & 0x7F;
        Ok(Self {
            min,
            hour: hour as u32,
            dom: dom_b as u32,
            mon: mon_b as u16,
            dow: dow_b as u8,
            dom_any,
            dow_any,
        })
    }

    /// Il minuto che contiene `unix` (secondi) corrisponde all'espressione nel fuso `tz`?
    pub fn matches(&self, unix: i64, tz: &TimeZone) -> bool {
        let Ok(t) = Timestamp::from_second(unix) else {
            return false;
        };
        let z = tz.to_datetime(t);
        let bit = |v: i8| 1u64 << v;
        let dom_ok = self.dom as u64 & bit(z.day()) != 0;
        let dow_ok = u64::from(self.dow) & bit(z.weekday().to_sunday_zero_offset()) != 0;
        let day_ok = match (self.dom_any, self.dow_any) {
            (false, false) => dom_ok || dow_ok,
            _ => dom_ok && dow_ok,
        };
        self.min & bit(z.minute()) != 0
            && self.hour as u64 & bit(z.hour()) != 0
            && u64::from(self.mon) & bit(z.month()) != 0
            && day_ok
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rome() -> TimeZone {
        TimeZone::get("Europe/Rome").unwrap()
    }

    /// 2026-12-08 (martedì) 07:30 a Roma = 06:30 UTC.
    const T: i64 = 1_796_711_400;

    #[test]
    fn cron_matches_in_local_time() {
        let tz = rome();
        assert!(Cron::parse("30 7 * * *").unwrap().matches(T, &tz));
        assert!(Cron::parse("30 7 * * *").unwrap().matches(T + 59, &tz));
        assert!(!Cron::parse("30 7 * * *").unwrap().matches(T + 60, &tz));
        assert!(
            !Cron::parse("30 6 * * *").unwrap().matches(T, &tz),
            "non UTC"
        );
        assert!(Cron::parse("*/15 6-8 * * 1-5").unwrap().matches(T, &tz));
        assert!(!Cron::parse("30 7 * * 0,6").unwrap().matches(T, &tz));
        assert!(Cron::parse("30 7 8 12 *").unwrap().matches(T, &tz));
        // giorno del mese o della settimana
        assert!(Cron::parse("30 7 1 * 2").unwrap().matches(T, &tz));
    }

    #[test]
    fn cron_rejects_bad_expressions() {
        for e in [
            "* * * *",
            "60 * * * *",
            "* 24 * * *",
            "*/0 * * * *",
            "a * * * *",
            "5-1 * * * *",
        ] {
            assert!(Cron::parse(e).is_err(), "{e}");
        }
    }
}
