//! API delle azioni col simulatore su un `duplex`: i gestori si chiamano direttamente (niente rete).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ampinvt::frame::checksum;
use ampinvt::sim::SimRegulator;
use axum::body::{to_bytes, Bytes};
use axum::extract::{Path, RawQuery, State};
use serde_json::{json, Value};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::auth::{Auth, Identity};
use crate::events::Hub;
use crate::link::bus::{spawn, BusConfig, BusHandle, Direction};
use crate::link::state::Link;
use crate::poll::{PollConfig, Poller};
use crate::store::Store;

pub(crate) struct Rig {
    pub(crate) st: AppState,
    sim: Arc<Mutex<SimRegulator>>,
    pub(crate) bus: BusHandle,
    poller: Poller,
}

impl Rig {
    pub(crate) async fn new() -> Self {
        let sim = Arc::new(Mutex::new(SimRegulator::new()));
        sim.lock().unwrap().advance(3600);
        let (a, mut io) = duplex(4096);
        let s2 = sim.clone();
        tokio::spawn(async move {
            let mut req = [0u8; 8];
            while io.read_exact(&mut req).await.is_ok() {
                let reply = s2.lock().unwrap().respond(&req);
                for c in reply.0 {
                    if io.write_all(&c.bytes).await.is_err() {
                        return;
                    }
                }
            }
        });
        let (bus, _j) = spawn(
            a,
            BusConfig {
                gap: Duration::from_millis(1),
                response_timeout: Duration::from_millis(150),
                silent_after: 3,
                ring: 256,
            },
        );
        let store = Arc::new(Mutex::new(Store::open_in_memory().unwrap()));
        let link = Arc::new(Link::new());
        link.install_online_for_test(bus.clone());
        let poller = Poller::new(
            bus.clone(),
            store.clone(),
            PollConfig::default(),
            TimeZone::get("Europe/Rome").unwrap(),
        );
        poller.step(unix_now()).await;
        let st = AppState {
            link,
            poller: Arc::new(Mutex::new(Some(poller.clone()))),
            store: store.clone(),
            tz: "Europe/Rome".into(),
            started: unix_now(),
            auth: Arc::new(Auth::new(None, None, true)),
            notifier: Arc::new(crate::notify::Notifier::new(store, Default::default()).unwrap()),
            events: Hub::new(),
            control: Arc::default(),
        };
        Self {
            st,
            sim,
            bus,
            poller,
        }
    }

    pub(crate) async fn plan(&self, p: &Principal, body: Value) -> (u16, Value) {
        out(plan(
            p.clone(),
            State(self.st.clone()),
            Bytes::from(body.to_string()),
        )
        .await)
        .await
    }

    pub(crate) async fn apply(
        &self,
        p: &Principal,
        id: &str,
        body: Value,
        now: i64,
    ) -> (u16, Value) {
        out(apply_at(&self.st, p, id, body.to_string().as_bytes(), now).await).await
    }

    pub(crate) async fn raw(&self, p: &Principal, hex: &str) -> (u16, Value) {
        out(raw(
            p.clone(),
            State(self.st.clone()),
            Bytes::from(json!({"hex": hex}).to_string()),
        )
        .await)
        .await
    }

    fn delay_on(&self) -> i64 {
        i64::from(self.sim.lock().unwrap().settings().delay_on_s)
    }

    pub(crate) fn tx(&self, f: impl Fn(&[u8]) -> bool) -> usize {
        self.bus
            .frames()
            .iter()
            .filter(|r| r.dir == Direction::Tx && f(&r.bytes))
            .count()
    }

    pub(crate) fn rows(&self) -> Vec<ActionRow> {
        self.st.store.lock().unwrap().actions(100).unwrap()
    }
}

pub(crate) async fn out(r: Response) -> (u16, Value) {
    let s = r.status().as_u16();
    let b = to_bytes(r.into_body(), 1 << 20).await.unwrap();
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

pub(crate) fn operator() -> Principal {
    Principal {
        identity: Identity::Token {
            id: 1,
            name: "op".into(),
        },
        role: Some(Role::Operator),
    }
}

pub(crate) fn admin() -> Principal {
    Principal {
        identity: Identity::User {
            sub: "admin-sub".into(),
            iat: Some(unix_now()),
            auth_at: Some(unix_now()),
            aal: Some("aal2".into()),
        },
        role: Some(Role::Admin),
    }
}

pub(crate) fn frame(cmd: u8, code: u8) -> String {
    let mut b = vec![1, cmd, code, 0, 0, 0, 0];
    b.push(checksum(&b));
    hex(&b)
}

pub(crate) fn backlight() -> Value {
    json!({"steps": [{"type": "command", "key": "backlight"}]})
}

fn write_delay(v: i64) -> Value {
    json!({"steps": [{"type": "write", "key": "delay_on", "value": v}]})
}

#[tokio::test]
async fn safe_si_applica_una_volta_sola_e_lascia_traccia() {
    let rig = Rig::new().await;
    let mut ev = rig.st.events.since(0).latest;
    let (c, p) = rig.plan(&operator(), backlight()).await;
    assert_eq!((c, p["class"].as_str()), (200, Some("safe")), "{p}");
    let id = p["id"].as_str().unwrap();
    let (c, r) = rig.apply(&operator(), id, json!({}), unix_now()).await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
    let (c, r) = rig.apply(&operator(), id, json!({}), unix_now()).await;
    assert_eq!((c, r["code"].as_str()), (410, Some("used")), "{r}");
    assert_eq!(rig.tx(|b| b[1] == 0xC0 && b[2] == 6), 1, "un solo invio");
    let rows = rig.rows();
    assert_eq!((rows.len(), rows[0].origin.as_str()), (1, "api"));
    assert_eq!(rows[0].actor, "token:1");
    let events = rig.st.events.since(ev);
    ev = events.events.len() as u64;
    assert_eq!(ev, 1);
    assert_eq!(events.events[0].topic, "action");
}

#[tokio::test]
async fn caution_chiede_la_conferma() {
    let rig = Rig::new().await;
    let want = rig.delay_on() + 1;
    let (_, p) = rig.plan(&operator(), write_delay(want)).await;
    assert_eq!(p["class"], "caution");
    let id = p["id"].as_str().unwrap();
    let (c, r) = rig.apply(&operator(), id, json!({}), unix_now()).await;
    assert_eq!((c, r["code"].as_str()), (428, Some("confirm")), "{r}");
    assert_eq!(rig.rows().len(), 0);
    // Il rifiuto non consuma il piano.
    let (c, r) = rig
        .apply(&operator(), id, json!({"confirm": true}), unix_now())
        .await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
    assert_eq!(rig.delay_on(), want);
    assert_eq!(rig.rows()[0].before, Some(want - 1));
}

#[tokio::test]
async fn piano_scaduto_e_409_e_niente_sul_bus() {
    let rig = Rig::new().await;
    let (_, p) = rig.plan(&operator(), backlight()).await;
    let id = p["id"].as_str().unwrap();
    let (c, r) = rig.apply(&operator(), id, json!({}), unix_now() + 61).await;
    assert_eq!((c, r["code"].as_str()), (409, Some("expired")), "{r}");
    assert_eq!(rig.tx(|b| b[1] == 0xC0), 0);
    let (c, _) = rig
        .apply(&operator(), "nessuno", json!({}), unix_now())
        .await;
    assert_eq!(c, 404);
}

#[tokio::test]
async fn impostazioni_cambiate_dopo_il_piano_sono_409() {
    let rig = Rig::new().await;
    let base = rig.delay_on();
    let (_, a) = rig.plan(&operator(), write_delay(base + 1)).await;
    let (_, b) = rig.plan(&operator(), write_delay(base + 2)).await;
    let ok = json!({"confirm": true});
    let (c, _) = rig
        .apply(
            &operator(),
            b["id"].as_str().unwrap(),
            ok.clone(),
            unix_now(),
        )
        .await;
    assert_eq!(c, 200);
    rig.poller.step(unix_now()).await;
    let (c, r) = rig
        .apply(&operator(), a["id"].as_str().unwrap(), ok, unix_now())
        .await;
    assert_eq!(
        (c, r["code"].as_str()),
        (409, Some("settings_changed")),
        "{r}"
    );
    assert_eq!(rig.delay_on(), base + 2);
}

#[tokio::test]
async fn ruoli_e_piani_di_altri() {
    let rig = Rig::new().await;
    let viewer = Principal {
        role: Some(Role::Viewer),
        ..operator()
    };
    assert_eq!(rig.plan(&viewer, backlight()).await.0, 403);
    // `danger` (tensione di float): l'operator non può nemmeno pianificarla.
    let body = json!({"steps": [{"type": "write", "key": "float_voltage", "value": 1360}]});
    assert_eq!(rig.plan(&operator(), body.clone()).await.0, 403);
    let (_, p) = rig.plan(&operator(), backlight()).await;
    let other = Principal {
        identity: Identity::Token {
            id: 2,
            name: "altro".into(),
        },
        ..operator()
    };
    let (c, r) = rig
        .apply(&other, p["id"].as_str().unwrap(), json!({}), unix_now())
        .await;
    assert_eq!((c, r["code"].as_str()), (403, Some("actor")), "{r}");
    // Admin recente con aal2: piano `danger` con frase.
    let (c, p) = rig.plan(&admin(), body).await;
    assert_eq!((c, p["class"].as_str()), (200, Some("danger")), "{p}");
    let id = p["id"].as_str().unwrap();
    let (c, r) = rig
        .apply(
            &admin(),
            id,
            json!({"confirm": true, "phrase": "no"}),
            unix_now(),
        )
        .await;
    assert_eq!((c, r["code"].as_str()), (428, Some("phrase")), "{r}");
    let phrase = p["phrase"].as_str().unwrap();
    let (c, r) = rig
        .apply(&admin(), id, json!({"phrase": phrase}), unix_now())
        .await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
    // Stessa azione con un accesso vecchio: rifiutata dalle guardie.
    let old = Principal {
        identity: Identity::User {
            sub: "admin-sub".into(),
            iat: Some(unix_now() - 3600),
            auth_at: Some(unix_now() - 3600),
            aal: Some("aal2".into()),
        },
        role: Some(Role::Admin),
    };
    rig.poller.step(unix_now()).await;
    let (_, p) = rig
        .plan(
            &old,
            json!({"steps": [{"type": "write", "key": "float_voltage", "value": 1370}]}),
        )
        .await;
    let (c, r) = rig
        .apply(
            &old,
            p["id"].as_str().unwrap(),
            json!({"phrase": p["phrase"]}),
            unix_now(),
        )
        .await;
    assert_eq!((c, r["code"].as_str()), (403, Some("recent")), "{r}");
}

#[tokio::test]
async fn raw_vietati_rifiutati_e_niente_sul_bus() {
    let rig = Rig::new().await;
    for (name, f) in [
        ("DE", frame(0xDE, 0)),
        ("D0 11", frame(0xD0, 0x11)),
        ("D0 0A", frame(0xD0, 0x0A)),
        ("indirizzo 2", {
            let mut b = vec![2, 0xB3, 1, 0, 0, 0, 0];
            b.push(checksum(&b));
            hex(&b)
        }),
        ("checksum", "01 B3 01 00 00 00 00 00".into()),
        ("lunghezza", "01 B3".into()),
        ("hex", "zz".into()),
    ] {
        let (c, r) = rig.raw(&admin(), &f).await;
        assert!(c == 400 || c == 403, "{name}: {c} {r}");
        assert_eq!(r["status"], c, "problem+json: {r}");
    }
    assert_eq!(rig.tx(|b| matches!(b[1], 0xDE | 0xD0) || b[0] != 1), 0);
    assert_eq!(rig.rows().len(), 0);
    // Un operator non può usare la console.
    assert_eq!(rig.raw(&operator(), &frame(0xB3, 1)).await.0, 403);
}

#[tokio::test]
async fn raw_ammesso_e_critical_con_frase_e_risposta() {
    let rig = Rig::new().await;
    let (c, p) = rig.raw(&admin(), &frame(0xC0, 6)).await;
    assert_eq!((c, p["class"].as_str()), (200, Some("critical")), "{p}");
    let id = p["id"].as_str().unwrap();
    let (c, r) = rig
        .apply(&admin(), id, json!({"phrase": p["phrase"]}), unix_now())
        .await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
    assert!(
        r["steps"][0]["rx"]
            .as_str()
            .is_some_and(|s| s.starts_with("01 C0 06")),
        "{r}"
    );
    assert_eq!(rig.rows()[0].kind, "raw");
}

#[tokio::test]
async fn orologio_pianifica_df_con_l_ora_locale() {
    let rig = Rig::new().await;
    let (c, p) = rig
        .plan(&operator(), json!({"steps": [{"type": "clock"}]}))
        .await;
    assert_eq!((c, p["class"].as_str()), (200, Some("caution")), "{p}");
    assert!(
        p["steps"][0]["frame"]
            .as_str()
            .unwrap()
            .starts_with("01 DF"),
        "{p}"
    );
    let (c, r) = rig
        .apply(
            &operator(),
            p["id"].as_str().unwrap(),
            json!({"confirm": true}),
            unix_now(),
        )
        .await;
    assert_eq!((c, r["state"].as_str()), (200, Some("applied")), "{r}");
}

#[tokio::test]
async fn elenco_con_filtri() {
    let rig = Rig::new().await;
    let (_, p) = rig.plan(&operator(), backlight()).await;
    rig.apply(
        &operator(),
        p["id"].as_str().unwrap(),
        json!({}),
        unix_now(),
    )
    .await;
    let (_, p) = rig
        .plan(&operator(), json!({"steps": [{"type": "clock"}]}))
        .await;
    rig.apply(
        &operator(),
        p["id"].as_str().unwrap(),
        json!({"confirm": true}),
        unix_now(),
    )
    .await;
    let get = |q: &str| {
        let (st, q) = (rig.st.clone(), q.to_owned());
        async move { out(list(operator(), State(st), RawQuery(Some(q))).await).await }
    };
    let (c, all) = get("").await;
    assert_eq!(
        (c, all["items"].as_array().unwrap().len()),
        (200, 2),
        "{all}"
    );
    assert_eq!(all["items"][0]["kind"], "clock", "dalla più recente");
    let (_, k) = get("kind=command").await;
    assert_eq!(k["items"].as_array().unwrap().len(), 1);
    let (_, s) = get("state=failed").await;
    assert_eq!(s["items"].as_array().unwrap().len(), 0);
    let (_, l) = get("limit=1").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    assert_eq!(get("kind=nulla").await.0, 400);
    let _ = Path(String::new());
}

#[tokio::test]
async fn una_riga_del_registro_con_i_frame_e_404_se_manca() {
    let rig = Rig::new().await;
    let (_, p) = rig.plan(&operator(), backlight()).await;
    rig.apply(
        &operator(),
        p["id"].as_str().unwrap(),
        json!({}),
        unix_now(),
    )
    .await;
    let id = rig.rows()[0].id;
    let one = |id: &str| {
        let (st, id) = (rig.st.clone(), id.to_owned());
        async move { out(super::one(operator(), State(st), Path(id)).await).await }
    };
    let (c, r) = one(&id.to_string()).await;
    assert_eq!(
        (c, r["id"].as_i64(), r["state"].as_str()),
        (200, Some(id), Some("applied")),
        "{r}"
    );
    assert!(
        r["tx"].as_str().is_some_and(|t| t.starts_with("01 C0")),
        "{r}"
    );
    assert!(r["rx"].as_str().is_some(), "{r}");
    let (c, r) = one("99999").await;
    assert_eq!((c, r["code"].as_str()), (404, Some("not_found")), "{r}");
    let (c, _) = one("abc").await;
    assert_eq!(c, 400);
}

#[tokio::test]
async fn il_client_che_si_stacca_non_perde_registro_ne_ritorno() {
    let rig = Rig::new().await;
    let who = admin();
    let body = json!({"steps": [{"type": "command", "key": "block_charge", "duration_s": 60}]});
    let (c, p) = rig.plan(&who, body).await;
    assert_eq!(c, 200, "{p}");
    let id = p["id"].as_str().unwrap();
    let ab = json!({"confirm": true, "phrase": p["phrase"]});
    let sent = || rig.tx(|b| b[1] == 0xC0 && b[2] == 2);
    // La connessione HTTP cade appena il comando è sul bus: axum lascia il futuro dell'handler.
    tokio::select! {
        biased;
        r = rig.apply(&who, id, ab, unix_now()) => panic!("finita prima del distacco: {r:?}"),
        () = async { while sent() == 0 { tokio::task::yield_now().await } } => {}
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(rig.rows().len(), 1, "riga nel registro");
    let armed = rig.st.store.lock().unwrap().armed_timed().unwrap();
    assert_eq!(armed.len(), 1, "ritorno armato");
}

#[tokio::test]
async fn due_piani_insieme_non_superano_il_bilancio_di_scritture() {
    let rig = Rig::new().await;
    let now = unix_now();
    let want = rig.delay_on() + 1;
    let (_, a) = rig.plan(&operator(), write_delay(want)).await;
    let (_, b) = rig.plan(&operator(), write_delay(want + 1)).await;
    // Resta una sola scrittura di `delay_on` per oggi.
    let code = ampinvt::registry::lookup("delay_on").unwrap().code;
    let row = ActionRow {
        id: 0,
        ts: now,
        plan_id: "prima".into(),
        step: 0,
        actor: "x".into(),
        origin: "api".into(),
        kind: "write".into(),
        key: "delay_on".into(),
        class: "caution".into(),
        cmd: 0xD0,
        code,
        tx_hex: String::new(),
        rx_hex: None,
        before: None,
        after: None,
        observed: None,
        duration_s: None,
        state: "applied".into(),
        detail: String::new(),
    };
    for _ in 1..crate::control::guard::WRITES_PER_PARAM_DAY {
        rig.st.store.lock().unwrap().insert_action(&row).unwrap();
    }
    let (who, ab) = (operator(), json!({"confirm": true}));
    let (ra, rb) = tokio::join!(
        rig.apply(&who, a["id"].as_str().unwrap(), ab.clone(), now),
        rig.apply(&who, b["id"].as_str().unwrap(), ab.clone(), now),
    );
    assert_eq!(rig.tx(|b| b[1] == 0xD0), 1, "{ra:?} {rb:?}");
}
