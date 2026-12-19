//! Automazioni (ARCHITETTURA §8): regole dichiarative (`rules`, parte pura), orari (`schedule`) e azioni che passano
//! sempre da `control` con l'attore `rule:<id>` e i permessi della regola (`act`).

pub mod act;
pub mod defaults;
pub mod engine;
pub mod macros;
pub mod pause;
pub mod preview;
pub mod rules;
pub mod schedule;
pub mod script;
