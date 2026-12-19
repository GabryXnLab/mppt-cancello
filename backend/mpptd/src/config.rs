//! Configurazione di `serve`: argomenti `--chiave valore` (anche da `MPPTD_<CHIAVE>` nell'ambiente, be-62b),
//! il codice di registrazione solo dall'ambiente.

use std::net::SocketAddr;

use ampinvt::registry::{Limits, Range};

use crate::control::guard::{LinkPower, Site};
use crate::notify::NotifyConfig;

#[derive(Debug, Clone)]
pub struct Config {
    pub http: SocketAddr,
    pub elfin: SocketAddr,
    pub db: String,
    pub tz: String,
    /// Mai nel repo: arriva dal parametro `register_code` del modulo (variabile `MPPT_CODE`).
    pub register_code: String,
    /// Login Hestia: senza emittente e JWKS valgono solo i token macchina.
    pub hestia_issuer: Option<String>,
    pub jwks_url: Option<String>,
    pub audience: String,
    /// Il primo admin (`sub` di Hestia), sempre admin.
    pub admin_sub: Option<String>,
    pub require_aal2: bool,
    /// Canali di notifica (§9); i token arrivano dall'ambiente in `serve`.
    pub notify: NotifyConfig,
    /// Interblocchi di sito e durate massime delle azioni a tempo (§6).
    pub site: Site,
    /// Limiti della batteria (§6), più stretti di quelli del regolatore.
    pub limits: Limits,
    /// `--demo`: simulatore in-process e archivio a parte (be-64), mai listener dell'Elfin vero.
    pub demo: bool,
}

/// Opzioni di `serve` leggibili anche dall'ambiente: `--link-power` ↔ `MPPTD_LINK_POWER`.
const FLAGS: &[&str] = &[
    "--http",
    "--elfin",
    "--db",
    "--tz",
    "--hestia-issuer",
    "--jwks-url",
    "--audience",
    "--admin-sub",
    "--require-aal2",
    "--ntfy-url",
    "--ntfy-topic",
    "--telegram-api",
    "--telegram-chat",
    "--telegram-thread",
    "--notify-min-wait",
    "--notify-max-repeats",
    "--link-power",
    "--allow-load-control",
    "--max-block-charge-s",
    "--max-load-off-s",
    "--charge-range",
    "--float-range",
    "--cutoff-range",
];

fn env_name(flag: &str) -> String {
    format!("MPPTD_{}", flag[2..].to_uppercase().replace('-', "_"))
}

/// Argomenti dall'ambiente prima dell'argv, che quindi vince (l'ultimo valore assegnato resta). Un valore vuoto
/// vale «non impostato» (Iris scrive così un parametro senza valore); con `--demo` l'ambiente non conta.
pub fn with_env(args: &[String], lookup: impl Fn(&str) -> Option<String>) -> Vec<String> {
    if args.iter().any(|a| a == "--demo") {
        return args.to_vec();
    }
    let mut out = Vec::new();
    for f in FLAGS {
        if let Some(v) = lookup(&env_name(f)).filter(|v| !v.is_empty()) {
            out.extend([f.to_string(), v]);
        }
    }
    out.extend_from_slice(args);
    out
}

/// `MIN-MAX` in centivolt.
fn range(flag: &str, v: &str) -> Result<Range, String> {
    let (a, b) = v.split_once('-').ok_or(format!("{flag}: serve MIN-MAX"))?;
    let (min, max): (i64, i64) = (
        a.parse().map_err(|e| format!("{flag}: {e}"))?,
        b.parse().map_err(|e| format!("{flag}: {e}"))?,
    );
    if min > max {
        return Err(format!("{flag}: minimo sopra il massimo"));
    }
    Ok(Range { min, max })
}

impl Config {
    /// `--http`, `--elfin`, `--db`, `--tz`, `--hestia-issuer`, `--jwks-url`, `--audience`, `--admin-sub`,
    /// `--demo` (da solo, vedi `demo`), `--require-aal2 true|false`, notifiche: `--ntfy-url`, `--ntfy-topic`, `--telegram-api`, `--telegram-chat`,
    /// `--telegram-thread`, `--notify-min-wait`, `--notify-max-repeats`, sito: `--link-power unknown|battery|load`,
    /// `--allow-load-control true|false`, `--max-block-charge-s`, `--max-load-off-s`, limiti in cV:
    /// `--charge-range`, `--float-range`, `--cutoff-range` (`MIN-MAX`); porta 0 = effimera (prove).
    pub fn parse(args: &[String], code: Option<String>) -> Result<Self, String> {
        let demo = args.iter().any(|a| a == "--demo");
        if demo {
            let args: Vec<String> = args.iter().filter(|a| *a != "--demo").cloned().collect();
            return crate::demo::parse(&args);
        }
        let mut c = Self {
            http: "127.0.0.1:8000".parse().expect("indirizzo costante"),
            elfin: "0.0.0.0:2502".parse().expect("indirizzo costante"),
            db: "/data/mppt.sqlite".into(),
            tz: "Europe/Rome".into(),
            register_code: code
                .filter(|c| !c.is_empty())
                .ok_or("manca MPPT_CODE (codice di registrazione dell'Elfin)")?,
            hestia_issuer: None,
            jwks_url: None,
            audience: "authenticated".into(),
            admin_sub: None,
            require_aal2: true,
            notify: NotifyConfig::default(),
            site: Site::default(),
            limits: Limits::default(),
            demo: false,
        };
        let mut it = args.iter();
        while let Some(k) = it.next() {
            let v = it.next().ok_or(format!("{k}: manca il valore"))?;
            match k.as_str() {
                "--http" => c.http = v.parse().map_err(|e| format!("--http: {e}"))?,
                "--elfin" => c.elfin = v.parse().map_err(|e| format!("--elfin: {e}"))?,
                "--db" => c.db.clone_from(v),
                "--tz" => c.tz.clone_from(v),
                "--hestia-issuer" => c.hestia_issuer = Some(v.clone()),
                "--jwks-url" => c.jwks_url = Some(v.clone()),
                "--audience" => c.audience.clone_from(v),
                "--admin-sub" => c.admin_sub = Some(v.clone()),
                "--require-aal2" => {
                    c.require_aal2 = v.parse().map_err(|_| "--require-aal2: true o false")?;
                }
                "--ntfy-url" => c.notify.ntfy_url = Some(v.clone()),
                "--ntfy-topic" => c.notify.ntfy_topic = Some(v.clone()),
                "--telegram-api" => c.notify.telegram_api.clone_from(v),
                "--telegram-chat" => c.notify.telegram_chat = Some(v.clone()),
                "--telegram-thread" => {
                    c.notify.telegram_thread =
                        Some(v.parse().map_err(|e| format!("--telegram-thread: {e}"))?);
                }
                "--notify-min-wait" => {
                    c.notify.min_wait_s =
                        v.parse().map_err(|e| format!("--notify-min-wait: {e}"))?;
                }
                "--notify-max-repeats" => {
                    c.notify.max_repeats = v
                        .parse()
                        .map_err(|e| format!("--notify-max-repeats: {e}"))?;
                }
                "--link-power" => {
                    c.site.link_power = match v.as_str() {
                        "unknown" => LinkPower::Unknown,
                        "battery" => LinkPower::Battery,
                        "load" => LinkPower::Load,
                        _ => return Err("--link-power: unknown, battery o load".into()),
                    };
                }
                "--allow-load-control" => {
                    c.site.allow_load_control = v
                        .parse()
                        .map_err(|_| "--allow-load-control: true o false")?;
                }
                "--max-block-charge-s" => {
                    c.site.max_block_charge_s = v
                        .parse()
                        .map_err(|e| format!("--max-block-charge-s: {e}"))?;
                }
                "--max-load-off-s" => {
                    c.site.max_load_off_s =
                        v.parse().map_err(|e| format!("--max-load-off-s: {e}"))?;
                }
                "--charge-range" => c.limits.charge_cv = range(k, v)?,
                "--float-range" => c.limits.float_cv = range(k, v)?,
                "--cutoff-range" => c.limits.cutoff_cv = range(k, v)?,
                _ => return Err(format!("argomento sconosciuto: {k}")),
            }
        }
        if c.hestia_issuer.is_some() != c.jwks_url.is_some() {
            return Err("--hestia-issuer e --jwks-url vanno insieme".into());
        }
        Ok(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(s: &[&str]) -> Vec<String> {
        s.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn env_options_with_argv_winning() {
        let env = |k: &str| match k {
            "MPPTD_TZ" => Some("UTC".into()),
            "MPPTD_LINK_POWER" => Some("battery".into()),
            "MPPTD_HTTP" => Some("127.0.0.1:9".into()),
            "MPPTD_ADMIN_SUB" => Some(String::new()),
            _ => None,
        };
        let args = with_env(&a(&["--http", "127.0.0.1:0"]), env);
        let c = Config::parse(&args, Some("c".into())).unwrap();
        assert_eq!(c.tz, "UTC");
        assert_eq!(c.site.link_power, LinkPower::Battery);
        assert_eq!(c.http.port(), 0, "l'argv vince sull'ambiente");
        assert_eq!(c.admin_sub, None, "vuoto = non impostato");
        assert_eq!(with_env(&a(&["--demo"]), env), a(&["--demo"]));
        // Ogni opzione della lista è accettata da `parse` (nessun nome d'ambiente orfano).
        for f in FLAGS {
            if let Err(e) = Config::parse(&a(&[f, "?"]), Some("c".into())) {
                assert!(!e.starts_with("argomento sconosciuto"), "{f}: {e}");
            }
        }
    }

    #[test]
    fn site_and_limits_flags() {
        let c = Config::parse(&[], Some("c".into())).unwrap();
        assert_eq!(c.site, Site::default());
        assert!(!c.site.allow_load_control && c.site.link_power == LinkPower::Unknown);
        let c = Config::parse(
            &a(&[
                "--link-power",
                "battery",
                "--allow-load-control",
                "true",
                "--max-load-off-s",
                "600",
                "--float-range",
                "1360-1380",
            ]),
            Some("c".into()),
        )
        .unwrap();
        assert_eq!(c.site.link_power, LinkPower::Battery);
        assert!(c.site.allow_load_control);
        assert_eq!(c.site.max_load_off_s, 600);
        assert_eq!(
            c.limits.float_cv,
            Range {
                min: 1360,
                max: 1380
            }
        );
        assert_eq!(c.limits.charge_cv, Limits::default().charge_cv);
        for bad in [
            ["--link-power", "x"],
            ["--float-range", "1380"],
            ["--float-range", "1380-1360"],
        ] {
            assert!(
                Config::parse(&a(&bad), Some("c".into())).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn parses_flags_and_requires_code() {
        let c = Config::parse(
            &a(&["--http", "127.0.0.1:0", "--db", "x.db"]),
            Some("c".into()),
        )
        .unwrap();
        assert_eq!((c.http.port(), c.db.as_str()), (0, "x.db"));
        assert!(Config::parse(&[], None).is_err());
        assert!(Config::parse(&a(&["--zzz", "1"]), Some("c".into())).is_err());
        assert!(Config::parse(&a(&["--http"]), Some("c".into())).is_err());
        assert!(Config::parse(&a(&["--jwks-url", "http://x"]), Some("c".into())).is_err());
        let c = Config::parse(
            &a(&[
                "--hestia-issuer",
                "i",
                "--jwks-url",
                "u",
                "--require-aal2",
                "false",
            ]),
            Some("c".into()),
        )
        .unwrap();
        assert!(!c.require_aal2 && c.hestia_issuer.as_deref() == Some("i"));
        let c = Config::parse(
            &a(&[
                "--ntfy-url",
                "http://x",
                "--ntfy-topic",
                "t",
                "--notify-max-repeats",
                "5",
            ]),
            Some("c".into()),
        )
        .unwrap();
        assert_eq!(
            (c.notify.max_repeats, c.notify.ntfy_topic.as_deref()),
            (5, Some("t"))
        );
    }
}
