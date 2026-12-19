//! Revisione di sicurezza (be-65): un giro vero di `mpptd serve` (porte effimere, mai 2502) con registrazione
//! del simulatore, un codice sbagliato e richieste con token valido e falso; nessun segreto nei suoi log.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_mpptd");
const CODE: &str = "codice-di-prova-log-7f3a";
const NTFY: &str = "segreto-ntfy-di-prova-91c2";
const TELEGRAM: &str = "123456:segreto-telegram-di-prova";
const FAKE: &str = "mppt_falso-token-di-prova-55e1";

struct Kill(Child);

impl Drop for Kill {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn get(addr: &str, path: &str, bearer: Option<&str>) -> String {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let auth = bearer.map_or(String::new(), |b| format!("Authorization: Bearer {b}\r\n"));
    write!(
        s,
        "GET {path} HTTP/1.1\r\nHost: x\r\n{auth}Connection: close\r\n\r\n"
    )
    .unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

#[test]
fn sicurezza_log_di_serve_senza_segreti() {
    assert!(std::env::var_os("MPPT_REGISTER").is_none());
    let dir = std::env::temp_dir().join(format!("mpptd-sicurezza-log-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("mppt.sqlite");
    let db = db.to_str().unwrap();

    let t = Command::new(BIN)
        .args(["token", "prova", "operator", "1", db])
        .output()
        .unwrap();
    assert!(t.status.success());
    let token = String::from_utf8(t.stdout).unwrap().trim().to_owned();
    assert!(token.starts_with("mppt_"));

    let mut serve = Command::new(BIN)
        .args([
            "serve",
            "--http",
            "127.0.0.1:0",
            "--elfin",
            "127.0.0.1:0",
            "--db",
            db,
        ])
        .args([
            "--telegram-api",
            "http://127.0.0.1:9",
            "--telegram-chat",
            "1",
        ])
        .args(["--ntfy-url", "http://127.0.0.1:9", "--ntfy-topic", "prova"])
        .env("MPPT_CODE", CODE)
        .env("MPPT_NTFY_TOKEN", NTFY)
        .env("MPPT_TELEGRAM_TOKEN", TELEGRAM)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(serve.stdout.take().unwrap());
    let stderr = serve.stderr.take().unwrap();
    let serve = Kill(serve);
    let mut first = String::new();
    out.read_line(&mut first).unwrap();
    let field = |k: &str| {
        first
            .split_whitespace()
            .find_map(|w| w.strip_prefix(k))
            .unwrap_or_else(|| panic!("{k} in {first}"))
            .to_owned()
    };
    let (http, elfin) = (field("http="), field("elfin="));
    assert!(!elfin.ends_with(":2502"));

    // Un codice sbagliato, poi il simulatore col codice giusto.
    TcpStream::connect(&elfin)
        .unwrap()
        .write_all(b"codice-sbagliato")
        .unwrap();
    let sim = Kill(
        Command::new(BIN)
            .args(["sim", &elfin])
            .env("MPPT_SIM_CODE", CODE)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let t0 = Instant::now();
    while !get(&http, "/health", None).contains("\"link\":\"online\"") {
        assert!(t0.elapsed() < Duration::from_secs(15), "mai online");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(get(&http, "/api/v1/state", Some(&token)).starts_with("HTTP/1.1 200"));
    assert!(get(&http, "/api/v1/state", Some(FAKE)).starts_with("HTTP/1.1 401"));
    assert!(get(&http, "/api/v1/me", Some("non-un-jwt")).starts_with("HTTP/1.1 401"));
    std::thread::sleep(Duration::from_millis(500));
    drop(sim);
    drop(serve);

    let mut rest = String::new();
    out.read_to_string(&mut rest).unwrap();
    let mut err = String::new();
    BufReader::new(stderr).read_to_string(&mut err).unwrap();
    let logs = format!("{first}{rest}{err}");
    for secret in [CODE, NTFY, TELEGRAM, &token, FAKE, "codice-sbagliato"] {
        assert!(!logs.contains(secret), "segreto nei log: {secret}\n{logs}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
