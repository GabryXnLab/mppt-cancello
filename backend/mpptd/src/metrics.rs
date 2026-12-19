//! Esposizione Prometheus (ARCHITETTURA §10).

use std::fmt::Write;
use std::sync::atomic::Ordering;

use crate::link::bus::Outcome;
use crate::link::state::Status;
use crate::poll::Snapshot;

/// Ingressi della pagina: tutto ciò che serve è già letto, qui si formatta soltanto.
pub struct Input<'a> {
    pub snap: Option<&'a Snapshot>,
    pub status: Status,
    pub bytes: Option<(u64, u64)>,
    /// Conteggio per esito dei frame ancora nell'anello (non cumulativo oltre la sua capienza).
    pub frames: [(Outcome, u64); 4],
    pub rejected: u64,
    /// La connessione corrente è cifrata; connessioni ammesse finora (tls, plain).
    pub tls: bool,
    pub conns: (u64, u64),
}

fn metric(out: &mut String, name: &str, kind: &str, help: &str) {
    let _ = writeln!(out, "# HELP {name} {help}\n# TYPE {name} {kind}");
}

fn gauge(out: &mut String, name: &str, help: &str, v: Option<f64>) {
    metric(out, name, "gauge", help);
    if let Some(v) = v {
        let _ = writeln!(out, "{name} {v}");
    }
}

pub fn render(i: &Input) -> String {
    let mut o = String::new();
    let rt = i.snap.and_then(|s| s.realtime);
    gauge(
        &mut o,
        "mppt_batt_volts",
        "Tensione della batteria",
        rt.map(|r| f64::from(r.batt_cv) / 100.0),
    );
    gauge(
        &mut o,
        "mppt_pv_volts",
        "Tensione del pannello",
        rt.map(|r| f64::from(r.pv_dv) / 10.0),
    );
    gauge(
        &mut o,
        "mppt_charge_amps",
        "Corrente di carica",
        rt.map(|r| f64::from(r.charge_ca) / 100.0),
    );
    gauge(
        &mut o,
        "mppt_power_watts",
        "Potenza di carica",
        i.snap.and_then(|s| s.power_w),
    );
    gauge(
        &mut o,
        "mppt_energy_today_wh",
        "Energia prodotta oggi",
        i.snap.and_then(|s| s.day_energy_wh).map(f64::from),
    );
    gauge(
        &mut o,
        "mppt_link_up",
        "1 se il regolatore risponde",
        Some(f64::from(u8::from(i.status == Status::Online))),
    );
    gauge(
        &mut o,
        "mppt_link_tls",
        "1 se il collegamento è cifrato",
        Some(f64::from(u8::from(i.tls))),
    );
    gauge(
        &mut o,
        "mppt_last_sample_age_seconds",
        "Età dell'ultima lettura",
        i.snap.and_then(|s| s.age_s).map(|a| a as f64),
    );
    metric(
        &mut o,
        "mppt_link_bytes_total",
        "counter",
        "Byte sul collegamento corrente",
    );
    if let Some((tx, rx)) = i.bytes {
        let _ = writeln!(
            o,
            "mppt_link_bytes_total{{dir=\"tx\"}} {tx}\nmppt_link_bytes_total{{dir=\"rx\"}} {rx}"
        );
    }
    metric(
        &mut o,
        "mppt_frames_total",
        "gauge",
        "Frame per esito nell'anello recente",
    );
    for (out, n) in i.frames {
        let _ = writeln!(
            o,
            "mppt_frames_total{{outcome=\"{}\"}} {n}",
            format!("{out:?}").to_lowercase()
        );
    }
    metric(
        &mut o,
        "mppt_actions_total",
        "counter",
        "Azioni sul regolatore per esito (be-41)",
    );
    metric(
        &mut o,
        "mppt_link_rejected_total",
        "counter",
        "Connessioni rifiutate dal listener",
    );
    let _ = writeln!(o, "mppt_link_rejected_total {}", i.rejected);
    metric(
        &mut o,
        "mppt_link_connections_total",
        "counter",
        "Connessioni ammesse per tipo",
    );
    let _ = writeln!(
        o,
        "mppt_link_connections_total{{kind=\"tls\"}} {}\nmppt_link_connections_total{{kind=\"plain\"}} {}",
        i.conns.0, i.conns.1
    );
    o
}

pub fn frame_counts(frames: &[crate::link::bus::FrameRecord]) -> [(Outcome, u64); 4] {
    [
        Outcome::Ok,
        Outcome::Checksum,
        Outcome::Timeout,
        Outcome::Resync,
    ]
    .map(|o| (o, frames.iter().filter(|f| f.outcome == o).count() as u64))
}

pub fn rejected(link: &crate::link::state::Link) -> u64 {
    link.rejected.load(Ordering::Relaxed)
}

pub fn conns(link: &crate::link::state::Link) -> (u64, u64) {
    (
        link.conns_tls.load(Ordering::Relaxed),
        link.conns_plain.load(Ordering::Relaxed),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_page_has_all_families_and_link_down() {
        let t = render(&Input {
            snap: None,
            status: Status::Offline,
            bytes: None,
            frames: frame_counts(&[]),
            rejected: 0,
            tls: false,
            conns: (0, 0),
        });
        for n in [
            "mppt_batt_volts",
            "mppt_pv_volts",
            "mppt_charge_amps",
            "mppt_power_watts",
            "mppt_energy_today_wh",
            "mppt_link_up",
            "mppt_link_tls",
            "mppt_last_sample_age_seconds",
            "mppt_link_bytes_total",
            "mppt_frames_total",
            "mppt_actions_total",
        ] {
            assert!(t.contains(&format!("# TYPE {n} ")), "{n}");
        }
        assert!(
            t.contains("mppt_link_up 0\n") && !t.lines().any(|l| l.starts_with("mppt_batt_volts "))
        );
    }
}
