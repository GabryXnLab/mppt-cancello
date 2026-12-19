//! Archivio SQLite (ARCHITETTURA §4): WAL, un solo scrittore.

mod access;
mod audit;
mod history;
mod macros;
pub mod maintain;
mod notify;
mod profiles;
mod rollup;
mod rules;
mod samples;
mod schema;
mod scripts;
mod settings;
mod timed;

use rusqlite::Connection;
use std::path::Path;

pub use access::{Member, TokenInfo};
pub use audit::{ActionRow, Budget};
pub use history::{DayRow, EnergyRow, Point, Source, SCALE, SERIES};
pub use macros::MacroRow;
pub use notify::AlertRow;
pub use profiles::ProfileRow;
pub use rollup::{GAP_S, LOCAL_TZ};
pub use rules::{RuleRow, RunRow};
pub use samples::{import_history, ImportReport, Sample};
pub use scripts::ScriptRow;
pub use settings::SettingsRow;
pub use timed::TimedRow;

#[derive(Debug)]
pub enum StoreError {
    Db(rusqlite::Error),
    Io(std::io::Error),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Db(e) => write!(f, "archivio: {e}"),
            Self::Io(e) => write!(f, "file: {e}"),
        }
    }
}
impl std::error::Error for StoreError {}
impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Db(e)
    }
}
impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        Self::init(Connection::open(path)?, true)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        Self::init(Connection::open_in_memory()?, false)
    }

    fn init(conn: Connection, wal: bool) -> Result<Self, StoreError> {
        if wal {
            conn.pragma_update(None, "journal_mode", "WAL")?;
        }
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        schema::migrate(&conn)?;
        Ok(Self { conn })
    }

    pub fn schema_version(&self) -> Result<u32, StoreError> {
        Ok(self
            .conn
            .query_row("SELECT max(version) FROM schema_version", [], |r| r.get(0))?)
    }

    pub fn kv_get(&self, key: &str) -> Result<Option<String>, StoreError> {
        let mut st = self.conn.prepare("SELECT value FROM kv WHERE key = ?1")?;
        let mut rows = st.query([key])?;
        Ok(rows.next()?.map(|r| r.get(0)).transpose()?)
    }

    pub fn kv_set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
            (key, value),
        )?;
        Ok(())
    }

    /// Salva `B2` solo se diverso dall'ultimo salvato; `true` se inserita una riga.
    pub fn save_settings_snapshot(
        &self,
        ts: i64,
        source: &str,
        raw: &[u8],
        decoded: &str,
    ) -> Result<bool, StoreError> {
        let last: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT raw FROM settings_snapshots ORDER BY ts DESC, rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .ok();
        if last.as_deref() == Some(raw) {
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO settings_snapshots (ts, source, raw, decoded) VALUES (?1, ?2, ?3, ?4)",
            (ts, source, raw, decoded),
        )?;
        Ok(true)
    }

    /// `source` di ogni istantanea di `B2`, dalla più vecchia.
    pub fn settings_sources(&self) -> Result<Vec<String>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT source FROM settings_snapshots ORDER BY ts, rowid")?;
        let rows = st.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn conn(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

#[cfg(test)]
mod rollup_tests;
#[cfg(test)]
mod tests;
