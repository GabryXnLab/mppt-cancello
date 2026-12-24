//! Rifiuti su socket loopback veri: il client deve leggere lo stato anche se ha mandato un corpo grande, e un corpo
//! lento o enorme non deve tenere occupata la connessione.

use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use tokio::net::TcpListener;

use crate::api::actions::tests::Rig;
use crate::api::router;
use crate::auth::{new_token, Role};
use crate::poll::unix_now;

const MIB: usize = 1024 * 1024;

async fn serve() -> (Rig, SocketAddr) {
    let rig = Rig::new().await;
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let app = router(rig.st.clone());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (rig, addr)
}

fn open(addr: SocketAddr, line: &str, headers: &str, len: usize) -> TcpStream {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    s.set_write_timeout(Some(Duration::from_secs(20))).unwrap();
    write!(
        s,
        "{line} HTTP/1.1\r\nHost: x\r\n{headers}Content-Length: {len}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    s
}

/// Manda tutto il corpo e poi legge: un reset in scrittura o in lettura fa fallire la prova.
fn send_all(addr: SocketAddr, line: &str, headers: &str, len: usize) -> String {
    let mut s = open(addr, line, headers, len);
    s.write_all(&vec![b'a'; len])
        .unwrap_or_else(|e| panic!("{line}, scrittura: {e}"));
    let mut out = String::new();
    s.read_to_string(&mut out)
        .unwrap_or_else(|e| panic!("{line}, lettura: {e}"));
    out
}

#[tokio::test(flavor = "multi_thread")]
async fn rifiuti_con_corpo_grande_arrivano_senza_reset() {
    let (rig, addr) = serve().await;
    let (token, hash) = new_token();
    rig.st
        .store
        .lock()
        .unwrap()
        .token_insert(
            "prova",
            Role::Viewer.as_str(),
            &hash,
            "test",
            unix_now(),
            None,
        )
        .unwrap();
    let auth = format!("Authorization: Bearer {token}\r\n");
    tokio::task::spawn_blocking(move || {
        for (line, headers, len, status) in [
            ("POST /api/v1/raw", "", 6 * MIB, 401),
            ("PUT /api/v1/members", "", 6 * MIB, 401),
            ("GET /api/v1/state", "", 6 * MIB, 401),
            ("POST /api/v1/settings/refresh", auth.as_str(), 6 * MIB, 403),
            ("POST /api/v1/inesistente", "", 6 * MIB, 404),
            // Oltre il limite di axum (2 MiB) ma sotto il tetto dello scarico.
            ("PUT /api/v1/members", auth.as_str(), 6 * MIB, 413),
        ] {
            let out = send_all(addr, line, headers, len);
            assert!(
                out.starts_with(&format!("HTTP/1.1 {status}")),
                "{line}: {out}"
            );
        }
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn rifiuto_con_corpo_lentissimo_risponde_e_chiude() {
    let (_rig, addr) = serve().await;
    tokio::task::spawn_blocking(move || {
        let mut s = open(addr, "POST /api/v1/raw", "", MIB);
        s.write_all(b"{").unwrap();
        // Nient'altro: la risposta e la chiusura arrivano comunque, entro il tempo di lettura.
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        assert!(out.starts_with("HTTP/1.1 401"), "{out}");
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn rifiuto_con_corpo_enorme_chiude_senza_leggerlo_tutto() {
    let (_rig, addr) = serve().await;
    tokio::task::spawn_blocking(move || {
        let len = 1024 * MIB;
        let mut s = open(addr, "POST /api/v1/raw", "", len);
        let chunk = vec![b'a'; MIB];
        let mut sent = 0;
        let err = loop {
            match s.write_all(&chunk) {
                Ok(()) => sent += MIB,
                Err(e) => break e,
            }
            assert!(sent < 64 * MIB, "il server legge senza tetto");
        };
        assert!(
            !matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut),
            "connessione tenuta aperta: {err}"
        );
    })
    .await
    .unwrap();
}
