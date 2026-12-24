//! `mpptd`: servizio che possiede la connessione con l'Elfin (ARCHITETTURA §1).

pub mod api;
pub mod auth;
pub mod auto;
pub mod config;
pub mod control;
pub mod ctl;
pub mod demo;
pub mod derive;
pub mod events;
pub mod link;
pub mod metrics;
pub mod notify;
pub mod poll;
pub mod serve;
pub mod server;
#[cfg(test)]
#[path = "sicurezza_tests.rs"]
mod sicurezza;
pub mod simclient;
pub mod store;
