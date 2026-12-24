//! `mpptd serve`: archivio, listener dell'Elfin, un poller per connessione e HTTP, con spegnimento ordinato.

use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use jiff::tz::TimeZone;
use tokio::net::TcpListener;

use crate::api::{self, AppState};
use crate::auth::jwks::{HttpSource, Jwks};
use crate::auth::jwt::Expect;
use crate::auth::Auth;
use crate::config::Config;
use crate::control::site::SiteSettings;
use crate::events::Hub;
use crate::link::listener::{self, ListenerConfig};
use crate::link::state::Link;
use crate::notify::{Notice, Notifier, Priority};
use crate::poll::{unix_now, PollConfig, Poller};
use crate::store::Store;

/// Un `kid` sconosciuto fa rileggere il JWKS al più una volta ogni 30 s.
const JWKS_REFETCH_S: i64 = 30;

/// Ctrl-C ovunque; SIGTERM solo su Unix (Windows non lo ha).
async fn shutdown_signal() {
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = tokio::signal::ctrl_c() => {}, () = term => {} }
}

/// Un `Poller` per ogni connessione: nasce col bus nuovo, finisce quando il bus si chiude.
async fn supervise(
    link: Arc<Link>,
    slot: Arc<Mutex<Option<Poller>>>,
    store: crate::poll::SharedStore,
    tz: TimeZone,
    hub: Hub,
    site: Arc<RwLock<SiteSettings>>,
) {
    loop {
        if let Some(bus) = link.bus().filter(|b| !b.is_closed()) {
            let pcfg = site.read().expect("sito avvelenato").poll();
            let p = Poller::new(bus, store.clone(), pcfg, tz.clone());
            *slot.lock().expect("stato avvelenato") = Some(p.clone());
            let fw = tokio::spawn(api::stream::forward_samples(p.clone(), hub.clone()));
            p.run().await;
            fw.abort();
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// Lega le porte, stampa `listening http=… elfin=…` (le prove leggono le porte effimere da qui) e serve.
pub async fn run(cfg: Config) -> Result<(), String> {
    let tz = TimeZone::get(&cfg.tz).map_err(|e| format!("fuso {}: {e}", cfg.tz))?;
    if cfg.demo {
        crate::demo::reset_archive(&cfg.db)?;
    }
    let store = Store::open(&cfg.db).map_err(|e| format!("archivio {}: {e}", cfg.db))?;
    if cfg.demo {
        crate::demo::install_token(&store)?;
    }
    crate::auto::defaults::seed(&store).map_err(|e| format!("regole predefinite: {e}"))?;
    crate::control::profile::seed(&store).map_err(|e| format!("profilo baseline: {e}"))?;
    // Parametri del modulo, poi le modifiche dall'app salvate nel `kv` (be-81), che hanno la precedenza.
    let base_poll = if cfg.demo {
        crate::demo::poll_config()
    } else {
        PollConfig::default()
    };
    let control = Arc::new(api::actions::Control::new(
        SiteSettings::new(cfg.site, cfg.limits, base_poll)
            .load(&store)
            .map_err(|e| format!("impostazioni di sito: {e}"))?,
    ));
    let store = Arc::new(Mutex::new(store));
    let elfin = TcpListener::bind(cfg.elfin)
        .await
        .map_err(|e| format!("elfin {}: {e}", cfg.elfin))?;
    let http = TcpListener::bind(cfg.http)
        .await
        .map_err(|e| format!("http {}: {e}", cfg.http))?;
    let (ea, ha) = (
        elfin.local_addr().map_err(|e| e.to_string())?,
        http.local_addr().map_err(|e| e.to_string())?,
    );

    let link = Arc::new(Link::new());
    let slot = Arc::new(Mutex::new(None));
    let mut lcfg = ListenerConfig::new(cfg.register_code);
    let data_dir = std::path::Path::new(&cfg.db)
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    if !cfg.demo {
        lcfg.tls =
            Some(crate::link::tls::server_config(data_dir).map_err(|e| format!("tls: {e}"))?);
    }
    let l = tokio::spawn(listener::run(elfin, lcfg, link.clone()));
    // Demo: il simulatore si collega al listener interno (loopback, porta effimera), senza TLS.
    let d = cfg
        .demo
        .then(|| tokio::spawn(crate::demo::run_sim(ea.to_string())));
    // Gli `id` dello stream partono dall'ora di avvio: quelli di prima del riavvio restano sotto (resync).
    let boot_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
    let hub = Hub::starting_at(boot_ms);
    let f = tokio::spawn(api::stream::forward_link(link.clone(), hub.clone()));
    let s = tokio::spawn(supervise(
        link.clone(),
        slot.clone(),
        store.clone(),
        tz.clone(),
        hub.clone(),
        control.site_settings.clone(),
    ));
    let mut ncfg = cfg.notify;
    ncfg.ntfy_token = std::env::var("MPPT_NTFY_TOKEN")
        .ok()
        .filter(|t| !t.is_empty());
    ncfg.telegram_token = std::env::var("MPPT_TELEGRAM_TOKEN")
        .ok()
        .filter(|t| !t.is_empty());
    let notifier = Arc::new(
        Notifier::new(store.clone(), ncfg)
            .map_err(|e| format!("notifiche: {e}"))?
            .with_events(hub.clone()),
    );
    let nt = notifier.clone();
    let t = tokio::spawn(crate::control::timed::run(
        link.clone(),
        store.clone(),
        hub.clone(),
        move |a| {
            let n = nt.clone();
            let notice = Notice {
                key: format!("timed-revert-{}", a.timed_id),
                priority: Priority::Urgent,
                title: format!("Ritorno di `{}` non riuscito", a.key),
                body: format!(
                    "Azione a tempo {}, tentativo {}: {}",
                    a.timed_id, a.attempts, a.detail
                ),
            };
            tokio::task::spawn_blocking(move || {
                if let Err(e) = n.send(&notice) {
                    eprintln!("avviso non registrato: {e}");
                }
            });
        },
    ));
    let r = tokio::spawn(crate::auto::engine::run(
        link.clone(),
        slot.clone(),
        store.clone(),
        Some(notifier.clone()),
        tz.clone(),
        control.site_settings.clone(),
        control.gate.clone(),
    ));
    let m = tokio::spawn(crate::store::maintain::run(store.clone(), tz));
    let jwt = match (cfg.hestia_issuer, cfg.jwks_url) {
        (Some(issuer), Some(url)) => Some((
            Expect {
                issuer,
                audience: cfg.audience,
            },
            Jwks::new(Box::new(HttpSource::new(&url)), JWKS_REFETCH_S),
        )),
        _ => None,
    };
    let auth = Auth::new(jwt, cfg.admin_sub, cfg.require_aal2);
    let auth = Arc::new(if cfg.demo {
        auth.with_demo_admin()
    } else {
        auth
    });
    let app = api::router(AppState {
        link,
        poller: slot,
        store,
        tz: cfg.tz,
        started: unix_now(),
        auth,
        notifier,
        events: hub,
        control,
    });

    if cfg.demo {
        println!(
            "listening http={ha} demo=1 token={} admin_token={}",
            crate::demo::DEMO_TOKEN,
            crate::demo::DEMO_ADMIN_TOKEN
        );
    } else {
        println!("listening http={ha} elfin={ea}");
    }
    crate::server::serve(
        http,
        app,
        crate::server::Limits::default(),
        shutdown_signal(),
    )
    .await;
    l.abort();
    if let Some(d) = d {
        d.abort();
    }
    s.abort();
    f.abort();
    t.abort();
    r.abort();
    m.abort();
    Ok(())
}
