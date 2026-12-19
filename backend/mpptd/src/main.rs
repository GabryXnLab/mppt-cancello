//! `mpptd`: sottocomandi. `sim` è il finto Elfin; gli altri arrivano con le voci successive.

use ampinvt::sim::SimRegulator;

const SUBCOMMANDS: [&str; 6] = ["serve", "sim", "import-history", "openapi", "ctl", "token"];

/// `mpptd sim [--tls] <host:porta> [accelerazione]`, codice di registrazione da `MPPT_SIM_CODE`.
/// Rifiuta la porta 2502: è quella del regolatore vero.
async fn sim(args: &[String]) -> i32 {
    let tls = args.iter().any(|a| a == "--tls");
    let args: Vec<&String> = args.iter().filter(|a| *a != "--tls").collect();
    let Some(addr) = args.first() else {
        eprintln!(
            "uso: MPPT_SIM_CODE=<codice di prova> mpptd sim [--tls] <host:porta> [accelerazione]"
        );
        return 64;
    };
    if addr.rsplit(':').next() == Some("2502") {
        eprintln!("mpptd sim: la porta 2502 è quella vera, mai nei test e nelle demo");
        return 64;
    }
    let accel = args.get(1).and_then(|a| a.parse().ok()).unwrap_or(1);
    let code = std::env::var("MPPT_SIM_CODE").unwrap_or_else(|_| "codice-di-prova".into());
    let run = if tls {
        mpptd::simclient::run_tls(addr, code.as_bytes(), SimRegulator::new(), accel).await
    } else {
        mpptd::simclient::run(addr, code.as_bytes(), SimRegulator::new(), accel).await
    };
    match run {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("mpptd sim: {e}");
            1
        }
    }
}

/// `mpptd import-history <history.jsonl> [archivio.sqlite]`.
fn import_history(args: &[String]) -> i32 {
    let Some(file) = args.first() else {
        eprintln!("uso: mpptd import-history <history.jsonl> [archivio.sqlite]");
        return 64;
    };
    let db = args.get(1).map_or("/data/mppt.sqlite", String::as_str);
    let res =
        mpptd::store::Store::open(db).and_then(|mut s| mpptd::store::import_history(&mut s, file));
    match res {
        Ok(r) => {
            println!(
                "letti {}, inseriti {}, scartati {}",
                r.read, r.inserted, r.discarded
            );
            0
        }
        Err(e) => {
            eprintln!("mpptd import-history: {e}");
            1
        }
    }
}

/// `mpptd token <nome> <viewer|operator> [giorni] [archivio.sqlite]`: crea un token macchina e lo stampa (una volta).
fn token(args: &[String]) -> i32 {
    use mpptd::auth::{new_token, Role};
    let (Some(name), Some(role)) = (args.first(), args.get(1).and_then(|r| Role::parse(r))) else {
        eprintln!("uso: mpptd token <nome> <viewer|operator> [giorni] [archivio.sqlite]");
        return 64;
    };
    if !role.allowed_for_token() {
        eprintln!("mpptd token: un token non è mai admin");
        return 64;
    }
    let days: i64 = match args.get(2).map(|d| d.parse()) {
        None => 366,
        Some(Ok(d)) if (1..=366).contains(&d) => d,
        _ => {
            eprintln!("mpptd token: giorni da 1 a 366");
            return 64;
        }
    };
    let db = args.get(3).map_or("/data/mppt.sqlite", String::as_str);
    let now = mpptd::poll::unix_now();
    let (t, h) = new_token();
    let res = mpptd::store::Store::open(db).and_then(|s| {
        s.token_insert(
            name,
            role.as_str(),
            &h,
            "cli",
            now,
            Some(now + days * 86_400),
        )
    });
    match res {
        Ok(_) => {
            println!("{t}");
            0
        }
        Err(e) => {
            eprintln!("mpptd token: {e}");
            1
        }
    }
}

/// `mpptd serve [--http a:p] [--elfin a:p] [--db file] [--tz zona] …` (o `MPPTD_*`), codice da `MPPT_CODE`.
async fn serve(args: &[String]) -> i32 {
    let cfg = match mpptd::config::Config::parse(
        &mpptd::config::with_env(args, |k| std::env::var(k).ok()),
        std::env::var("MPPT_CODE").ok(),
    ) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("mpptd serve: {e}");
            return 64;
        }
    };
    match mpptd::serve::run(cfg).await {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("mpptd serve: {e}");
            1
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("serve") => serve(&args[1..]).await,
        Some("sim") => sim(&args[1..]).await,
        Some("import-history") => import_history(&args[1..]),
        Some("token") => token(&args[1..]),
        Some("openapi") => mpptd::api::openapi::run(&args[1..]),
        Some("ctl") => mpptd::ctl::run(&args[1..]),
        Some(c) if SUBCOMMANDS.contains(&c) => {
            eprintln!("mpptd {c}: non ancora implementato");
            2
        }
        _ => {
            eprintln!("uso: mpptd <{}>", SUBCOMMANDS.join("|"));
            64
        }
    };
    std::process::exit(code);
}
