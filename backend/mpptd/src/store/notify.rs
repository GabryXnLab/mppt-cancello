//! Avvisi (`alerts`, ARCHITETTURA §4): un episodio per riga, aperto finché la causa non rientra.

use rusqlite::OptionalExtension;

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlertRow {
    pub id: i64,
    pub key: String,
    /// `open` o `resolved`.
    pub state: String,
    pub priority: String,
    pub title: String,
    pub body: String,
    pub opened_at: i64,
    pub last_sent: i64,
    pub resolved_at: Option<i64>,
    /// Avvisi davvero inviati nell'episodio.
    pub repeats: i64,
    /// Ripetizioni trattenute da attesa minima o limitatore.
    pub suppressed: i64,
    /// Presa visione (be-78): quando e da chi.
    pub acked_at: Option<i64>,
    pub acked_by: Option<String>,
}

const COLS: &str =
    "id, key, state, priority, title, body, opened_at, last_sent, resolved_at, repeats, suppressed, acked_at, acked_by";

fn row(r: &rusqlite::Row) -> rusqlite::Result<AlertRow> {
    Ok(AlertRow {
        id: r.get(0)?,
        key: r.get(1)?,
        state: r.get(2)?,
        priority: r.get(3)?,
        title: r.get(4)?,
        body: r.get(5)?,
        opened_at: r.get(6)?,
        last_sent: r.get(7)?,
        resolved_at: r.get(8)?,
        repeats: r.get(9)?,
        suppressed: r.get(10)?,
        acked_at: r.get(11)?,
        acked_by: r.get(12)?,
    })
}

impl Store {
    pub fn open_alert(&self, key: &str) -> Result<Option<AlertRow>, StoreError> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {COLS} FROM alerts WHERE key = ?1 AND state = 'open'"),
                [key],
                row,
            )
            .optional()?)
    }

    pub fn alert_open_new(
        &self,
        key: &str,
        priority: &str,
        title: &str,
        body: &str,
        now: i64,
    ) -> Result<i64, StoreError> {
        self.conn.execute(
            "INSERT INTO alerts (key, state, priority, title, body, opened_at, last_sent, repeats, suppressed)
             VALUES (?1, 'open', ?2, ?3, ?4, ?5, ?5, 1, 0)",
            rusqlite::params![key, priority, title, body, now],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn alert_repeated(&self, id: i64, body: &str, now: i64) -> Result<(), StoreError> {
        self.conn.execute(
            "UPDATE alerts SET repeats = repeats + 1, last_sent = ?2, body = ?3 WHERE id = ?1",
            rusqlite::params![id, now, body],
        )?;
        Ok(())
    }

    pub fn alert_suppressed(&self, id: i64) -> Result<(), StoreError> {
        self.conn.execute(
            "UPDATE alerts SET suppressed = suppressed + 1 WHERE id = ?1",
            [id],
        )?;
        Ok(())
    }

    pub fn alert_resolve(&self, id: i64, now: i64) -> Result<(), StoreError> {
        self.conn.execute(
            "UPDATE alerts SET state = 'resolved', resolved_at = ?2 WHERE id = ?1",
            rusqlite::params![id, now],
        )?;
        Ok(())
    }

    /// Prima gli aperti, poi i rientrati, i più recenti in testa.
    pub fn alerts(&self, limit: u32) -> Result<Vec<AlertRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM alerts ORDER BY (state = 'open') DESC, id DESC LIMIT ?1"
        ))?;
        let rows = st.query_map([limit], row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn alert(&self, id: i64) -> Result<Option<AlertRow>, StoreError> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {COLS} FROM alerts WHERE id = ?1"),
                [id],
                row,
            )
            .optional()?)
    }

    /// Segna la presa visione; `false` se l'avviso era già confermato (resta il primo attore).
    pub fn alert_ack(&self, id: i64, actor: &str, now: i64) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "UPDATE alerts SET acked_at = ?2, acked_by = ?3 WHERE id = ?1 AND acked_at IS NULL",
            rusqlite::params![id, now, actor],
        )? == 1)
    }

    /// Avvisi aperti, i più recenti in testa (`alerts` di `/state`).
    pub fn open_alerts(&self) -> Result<Vec<AlertRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM alerts WHERE state = 'open' ORDER BY id DESC"
        ))?;
        let rows = st.query_map([], row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}
