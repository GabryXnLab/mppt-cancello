use super::*;
use crate::link::listener::{self, ListenerConfig};
use crate::link::state::{Link, Status};
use crate::simclient;
use ampinvt::sim::SimRegulator;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::time::timeout;

const CODE: &[u8] = b"codice-di-prova";

async fn start(dir: &Path) -> (std::net::SocketAddr, Arc<Link>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    assert_ne!(addr.port(), 2502);
    let mut cfg = ListenerConfig::new(CODE);
    cfg.register_timeout = Duration::from_secs(2);
    cfg.bus.gap = Duration::from_millis(5);
    cfg.tls = Some(server_config(dir).unwrap());
    let link = Arc::new(Link::new());
    tokio::spawn(listener::run(l, cfg, link.clone()));
    (addr, link)
}

async fn online(link: &Link) {
    let mut w = link.watch_status();
    timeout(Duration::from_secs(5), w.wait_for(|s| *s == Status::Online))
        .await
        .expect("collegamento non online")
        .unwrap();
}

fn tmp(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("mpptd-tls-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

#[tokio::test]
async fn tls_round_trip_counts_as_tls() {
    let dir = tmp("tls");
    let (addr, link) = start(&dir).await;
    let c = tokio::spawn(async move {
        let _ = simclient::run_tls(&addr.to_string(), CODE, SimRegulator::new(), 1).await;
    });
    online(&link).await;
    assert!(link.is_tls());
    assert_eq!(link.conns_tls.load(Ordering::Relaxed), 1);
    assert_eq!(link.conns_plain.load(Ordering::Relaxed), 0);
    c.abort();
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn plain_round_trip_keeps_registration_code() {
    let dir = tmp("plain");
    let (addr, link) = start(&dir).await;
    let c = tokio::spawn(async move {
        let _ = simclient::run(&addr.to_string(), CODE, SimRegulator::new(), 1).await;
    });
    online(&link).await;
    assert!(!link.is_tls());
    assert_eq!(link.conns_plain.load(Ordering::Relaxed), 1);
    assert_eq!(link.rejected.load(Ordering::Relaxed), 0);
    c.abort();
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn certificate_is_generated_once_and_reused() {
    let dir = tmp("reuse");
    server_config(&dir).unwrap();
    let first = std::fs::read(dir.join(CERT_FILE)).unwrap();
    server_config(&dir).unwrap();
    assert_eq!(first, std::fs::read(dir.join(CERT_FILE)).unwrap());
    // Solo Unix: Windows non ha i bit di permesso, la chiave segue l'ACL della cartella.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join(KEY_FILE))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0);
    }
    let _ = std::fs::remove_dir_all(dir);
}
