//! Revisione di sicurezza (be-65): i controlli minimi prima del taglio, uno per test, e i difetti corretti.
//! Filtro: `cargo test -p mpptd sicurezza` (con `tests/it/sicurezza.rs`, che prova i log del binario).

use std::collections::BTreeSet;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use ampinvt::frame::checksum;
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

use crate::api::actions::tests::{admin, frame, Rig};
use crate::api::{openapi, router};
use crate::link::listener::{self, ListenerConfig};
use crate::link::state::Link;
use crate::poll::unix_now;

const CODE: &[u8] = b"codice-di-prova-sicurezza";

/// Le sole rotte senza token. `/metrics` non ha una porta interna sua: sta sulla porta HTTP come le altre
/// (residuo dichiarato); `/api/v1/meta` e `/api/v1/openapi.json` sono pubbliche per scelta (ARCHITETTURA §5).
const PUBLIC: [&str; 4] = [
    "/health",
    "/metrics",
    "/api/v1/meta",
    "/api/v1/openapi.json",
];

fn hex(b: &[u8]) -> String {
    b.iter()
        .map(|x| format!("{x:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn with_sum(mut b: Vec<u8>) -> String {
    b.push(checksum(&b));
    hex(&b)
}

/// Rotte del router (lo schema coincide col router: `rotte_e_schema_coincidono`) con l'indicazione «pubblica».
fn routes() -> Vec<(String, String, bool)> {
    let doc = openapi::document();
    let mut out = vec![];
    for (path, item) in doc["paths"].as_object().unwrap() {
        for (method, op) in item.as_object().unwrap() {
            let public = op["security"] == json!([]);
            out.push((method.to_uppercase(), path.clone(), public));
        }
    }
    out
}

#[test]
fn sicurezza_nessuna_rotta_senza_ruolo_fuori_dall_allowlist() {
    let public: BTreeSet<String> = routes().into_iter().filter(|r| r.2).map(|r| r.1).collect();
    let want: BTreeSet<String> = PUBLIC.iter().map(|p| (*p).to_owned()).collect();
    assert_eq!(public, want, "rotte senza token nello schema");
}

#[tokio::test(flavor = "multi_thread")]
async fn sicurezza_senza_token_ogni_rotta_protetta_risponde_401() {
    let rig = Rig::new().await;
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let app = router(rig.st.clone());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let calls = routes();
    let got = tokio::task::spawn_blocking(move || {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(5)))
            .build()
            .new_agent();
        calls
            .into_iter()
            .map(|(m, path, public)| {
                let url = format!("{base}{}", path.replace("{id}", "x").replace("{plan}", "x"));
                let status = match m.as_str() {
                    "GET" => agent.get(&url).call(),
                    "DELETE" => agent.delete(&url).call(),
                    "POST" => agent.post(&url).send("{}"),
                    "PUT" => agent.put(&url).send("{}"),
                    m => panic!("metodo {m}"),
                }
                .unwrap()
                .status()
                .as_u16();
                (m, path, public, status)
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap();
    assert!(got.len() > 50, "poche rotte: {}", got.len());
    for (m, path, public, status) in got {
        if public {
            assert!(PUBLIC.contains(&path.as_str()), "{m} {path} pubblica");
            assert_eq!(status, 200, "{m} {path}");
        } else {
            assert_eq!(status, 401, "{m} {path} senza token");
        }
    }
}

#[tokio::test]
async fn sicurezza_raw_rifiuta_i_vietati_e_non_invia_nulla() {
    let rig = Rig::new().await;
    let before = rig.tx(|_| true);
    for (name, f) in [
        ("DE", frame(0xDE, 0)),
        ("D0 11", frame(0xD0, 0x11)),
        ("D0 0A", frame(0xD0, 0x0A)),
        ("DB 11", frame(0xDB, 0x11)),
        ("DB 0A", frame(0xDB, 0x0A)),
        ("indirizzo 0", with_sum(vec![0, 0xB3, 1, 0, 0, 0, 0])),
        ("indirizzo 2", with_sum(vec![2, 0xB3, 1, 0, 0, 0, 0])),
        ("indirizzo 2 e DE", with_sum(vec![2, 0xDE, 0, 0, 0, 0, 0])),
    ] {
        let (c, r) = rig.raw(&admin(), &f).await;
        assert_eq!(
            (c, r["code"].as_str()),
            (400, Some("forbidden")),
            "{name}: {r}"
        );
    }
    assert_eq!(rig.tx(|_| true), before, "niente sul bus");
    assert_eq!(rig.rows().len(), 0);
}

/// Difetto corretto: la console di frame aggirava l'interblocco del carico e la regola «solo a tempo».
#[tokio::test]
async fn sicurezza_raw_non_aggira_interblocco_ne_azioni_a_tempo() {
    let rig = Rig::new().await;
    let before = rig.tx(|_| true);
    for (name, f) in [("C0 02", frame(0xC0, 2)), ("C0 04", frame(0xC0, 4))] {
        let (c, r) = rig.raw(&admin(), &f).await;
        assert_eq!(
            (c, r["code"].as_str()),
            (400, Some("timed_only")),
            "{name}: {r}"
        );
    }
    for (name, f) in [
        ("D0 0C", frame(0xD0, 0x0C)),
        ("D0 23", with_sum(vec![1, 0xD0, 0x23, 0, 0, 0x04, 0x9C])),
    ] {
        let (c, p) = rig.raw(&admin(), &f).await;
        assert_eq!(c, 200, "{name}: {p}");
        let id = p["id"].as_str().unwrap();
        let body = json!({"confirm": true, "phrase": p["phrase"]});
        let (c, r) = rig.apply(&admin(), id, body, unix_now()).await;
        assert_eq!(
            (c, r["code"].as_str()),
            (422, Some("interlock")),
            "{name}: {r}"
        );
    }
    assert_eq!(rig.tx(|_| true), before, "niente sul bus");
}

#[tokio::test(flavor = "multi_thread")]
async fn sicurezza_un_piano_non_si_applica_due_volte() {
    let rig = Arc::new(Rig::new().await);
    let op = crate::api::actions::tests::operator();
    let (c, p) = rig
        .plan(
            &op,
            json!({"steps": [{"type": "command", "key": "backlight"}]}),
        )
        .await;
    assert_eq!(c, 200, "{p}");
    let id = p["id"].as_str().unwrap().to_owned();
    // Due apply insieme: uno solo passa.
    let go = |rig: Arc<Rig>, id: String, op: crate::auth::Principal| async move {
        rig.apply(&op, &id, json!({}), unix_now()).await
    };
    let (a, b) = tokio::join!(
        tokio::spawn(go(rig.clone(), id.clone(), op.clone())),
        tokio::spawn(go(rig.clone(), id.clone(), op.clone())),
    );
    let mut codes = [a.unwrap().0, b.unwrap().0];
    codes.sort_unstable();
    assert_eq!(codes, [200, 410]);
    let (c, r) = rig.apply(&op, &id, json!({}), unix_now()).await;
    assert_eq!((c, r["code"].as_str()), (410, Some("used")), "{r}");
    assert_eq!(rig.tx(|b| b[1] == 0xC0 && b[2] == 6), 1, "un solo invio");
    assert_eq!(rig.rows().len(), 1);
}

async fn listener(timeout: Duration, tls: bool) -> (std::net::SocketAddr, Arc<Link>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    assert_ne!(addr.port(), 2502);
    let mut cfg = ListenerConfig::new(CODE);
    cfg.register_timeout = timeout;
    cfg.bus.gap = Duration::from_millis(5);
    if tls {
        let dir = std::env::temp_dir().join(format!("mpptd-sicurezza-{}", std::process::id()));
        cfg.tls = Some(crate::link::tls::server_config(&dir).unwrap());
    }
    let link = Arc::new(Link::new());
    tokio::spawn(listener::run(l, cfg, link.clone()));
    (addr, link)
}

async fn rejected(link: &Link, n: u64) {
    for _ in 0..200 {
        if link.rejected.load(Ordering::Relaxed) >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!(
        "rifiutate {} invece di {n}",
        link.rejected.load(Ordering::Relaxed)
    );
}

#[tokio::test]
async fn sicurezza_registrazione_solo_col_codice_esatto() {
    let (addr, link) = listener(Duration::from_secs(2), false).await;
    let mut long = CODE.to_vec();
    long.push(b'x');
    for (i, bad) in [&CODE[..CODE.len() - 1], &long[..], b"", &[0u8; 4096][..]]
        .into_iter()
        .enumerate()
    {
        let mut s = TcpStream::connect(addr).await.unwrap();
        s.write_all(bad).await.unwrap();
        if bad.is_empty() {
            s.shutdown().await.unwrap();
        }
        rejected(&link, i as u64 + 1).await;
    }
    assert!(link.bus().is_none());
}

/// Difetto corretto: primo byte, handshake TLS e codice avevano ciascuno il suo `register_timeout` (fino a 3×):
/// ora uno solo per tutti, come dice §2 («entro 10 s»).
#[tokio::test]
async fn sicurezza_registrazione_tls_entro_un_solo_tempo() {
    let (addr, link) = listener(Duration::from_millis(500), true).await;
    let mut tcp = TcpStream::connect(addr).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let name = rustls::pki_types::ServerName::try_from("mpptd").unwrap();
    let tls = tokio_rustls::TlsConnector::from(crate::link::tls::insecure_client_config())
        .connect(name, &mut tcp)
        .await;
    let mut tls = tls.expect("handshake entro il tempo");
    tokio::time::sleep(Duration::from_millis(350)).await;
    let _ = tls.write_all(CODE).await;
    let _ = tls.flush().await;
    rejected(&link, 1).await;
    assert!(link.bus().is_none(), "codice arrivato oltre il tempo");
}

#[test]
fn sicurezza_piano_raw_chiede_admin_recente_e_aal2() {
    use crate::control::plan::Requires;
    let r = Requires::for_class(ampinvt::registry::Class::Critical);
    assert_eq!(r.role, crate::auth::Role::Admin);
    assert!(r.confirm && r.phrase && r.recent && r.aal2);
}
