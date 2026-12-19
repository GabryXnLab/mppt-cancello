//! Modalità demo (be-64): `mpptd serve --demo` avvia nello stesso processo il simulatore a tempo accelerato al posto
//! dell'Elfin, con un archivio a parte e un token di sola dimostrazione. Serve a sviluppare la UI senza toccare il cancello.
//!
//! Il listener interno è su loopback a porta effimera (mai 2502); `--demo` rifiuta ogni opzione che aprirebbe
//! il listener vero, un archivio di produzione o il login Hestia.

use std::time::Duration;

use ampinvt::sim::SimRegulator;

use crate::auth::token_hash;
use crate::config::Config;
use crate::poll::{unix_now, PollConfig};
use crate::store::Store;

/// Token fisso, valido solo con `--demo` (l'archivio demo è ricreato a ogni avvio): ruolo operator, mai admin.
pub const DEMO_TOKEN: &str = "mppt_demo-solo-dimostrazione";
/// Token admin fisso (be-84), riconosciuto solo da `Auth::with_demo_admin` (cioè con `--demo`): un utente admin con
/// accesso recente e aal2, perché la UI collaudi contro il simulatore le azioni `danger`/`critical`.
pub const DEMO_ADMIN_TOKEN: &str = "mppt_demo-admin-solo-dimostrazione";
pub const DEMO_ADMIN_SUB: &str = "demo-admin";
/// Secondi simulati per secondo reale: un giorno intero in 144 s.
pub const ACCEL: u64 = 600;
pub const DEMO_CODE: &str = "codice-demo-interno";
const DEFAULT_DB: &str = "/data/demo.sqlite";

/// Opzioni ammesse con `--demo`: niente listener, login o archivio di produzione.
pub fn parse(args: &[String]) -> Result<Config, String> {
    let mut it = args.iter();
    let mut rest = Vec::new();
    let mut db = DEFAULT_DB.to_string();
    while let Some(k) = it.next() {
        match k.as_str() {
            "--elfin" | "--hestia-issuer" | "--jwks-url" | "--admin-sub" | "--audience" => {
                return Err(format!("{k}: non ammesso con --demo"));
            }
            "--db" => db = it.next().ok_or("--db: manca il valore")?.clone(),
            _ => {
                rest.push(k.clone());
                rest.extend(it.next().cloned());
            }
        }
    }
    let name = std::path::Path::new(&db)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.contains("demo") {
        return Err(format!(
            "--db {db}: con --demo il nome del file deve contenere «demo» (l'archivio è ricreato a ogni avvio)"
        ));
    }
    let mut c = Config::parse(&rest, Some(DEMO_CODE.into()))?;
    c.db = db;
    c.elfin = "127.0.0.1:0".parse().expect("indirizzo costante");
    c.demo = true;
    Ok(c)
}

/// Archivio nuovo a ogni avvio: i dati demo non si accumulano e il token è sempre quello.
pub fn reset_archive(db: &str) -> Result<(), String> {
    for suffix in ["", "-wal", "-shm"] {
        match std::fs::remove_file(format!("{db}{suffix}")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("archivio demo {db}: {e}")),
        }
    }
    Ok(())
}

pub fn install_token(store: &Store) -> Result<(), String> {
    store
        .token_insert(
            "demo",
            "operator",
            &token_hash(DEMO_TOKEN),
            "demo",
            unix_now(),
            None,
        )
        .map(|_| ())
        .map_err(|e| format!("token demo: {e}"))
}

/// Cadenze strette perché stato, SSE e storico si muovano a vista d'occhio.
pub fn poll_config() -> PollConfig {
    PollConfig {
        idle: Duration::from_secs(2),
        live: Duration::from_secs(1),
        ..PollConfig::default()
    }
}

/// Il simulatore si collega al listener interno e vi resta (si riconnette se cade).
pub async fn run_sim(addr: String) {
    loop {
        let _ =
            crate::simclient::run(&addr, DEMO_CODE.as_bytes(), SimRegulator::new(), ACCEL).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(s: &[&str]) -> Vec<String> {
        s.iter().map(ToString::to_string).collect()
    }

    fn parse_demo(s: &[&str]) -> Result<Config, String> {
        Config::parse(&a(s), None)
    }

    #[test]
    fn demo_needs_no_code_and_uses_loopback() {
        let c = parse_demo(&["--demo"]).unwrap();
        assert!(c.demo && c.db == DEFAULT_DB);
        assert!(c.http.ip().is_loopback() && c.elfin.ip().is_loopback() && c.elfin.port() == 0);
        let c = parse_demo(&[
            "--http",
            "127.0.0.1:0",
            "--demo",
            "--db",
            "/tmp/x-demo.sqlite",
        ])
        .unwrap();
        assert_eq!((c.http.port(), c.db.as_str()), (0, "/tmp/x-demo.sqlite"));
    }

    #[test]
    fn demo_refuses_listener_login_and_production_archive() {
        for bad in [
            &["--demo", "--elfin", "127.0.0.1:0"][..],
            &["--demo", "--elfin", "0.0.0.0:2502"],
            &["--demo", "--hestia-issuer", "i", "--jwks-url", "u"],
            &["--demo", "--admin-sub", "x"],
            &["--demo", "--db", "/data/mppt.sqlite"],
        ] {
            assert!(parse_demo(bad).is_err(), "{bad:?}");
        }
        assert!(
            Config::parse(&[], None).is_err(),
            "senza --demo il codice serve"
        );
    }

    #[test]
    fn demo_token_is_never_admin_and_archive_is_recreated() {
        let dir = std::env::temp_dir().join(format!("mpptd-demo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("demo.sqlite").to_string_lossy().into_owned();
        for _ in 0..2 {
            reset_archive(&db).unwrap();
            let s = Store::open(&db).unwrap();
            install_token(&s).unwrap();
        }
        let s = Store::open(&db).unwrap();
        let t = s
            .token_by_hash(&token_hash(DEMO_TOKEN), unix_now())
            .unwrap()
            .unwrap();
        assert_eq!(t.role, "operator");
        let _ = std::fs::remove_dir_all(dir);
    }
}
