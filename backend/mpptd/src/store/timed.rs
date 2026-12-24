//! Azioni a tempo (`timed_actions`, ARCHITETTURA §6.1): la riga sopravvive al riavvio finché il ritorno non riesce.

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimedRow {
    pub id: i64,
    pub plan_id: String,
    pub actor: String,
    /// Comando a tempo (`block_charge`, `load_off`) e il suo opposto.
    pub key: String,
    pub revert_key: String,
    pub started: i64,
    pub due: i64,
    /// `armed` finché il ritorno non è `applied`, poi `reverted`.
    pub state: String,
    pub attempts: i64,
    pub last_try: Option<i64>,
    pub detail: String,
}

const COLS: &str =
    "id, plan_id, actor, key, revert_key, started, due, state, attempts, last_try, detail";

fn row(r: &rusqlite::Row) -> rusqlite::Result<TimedRow> {
    Ok(TimedRow {
        id: r.get(0)?,
        plan_id: r.get(1)?,
        actor: r.get(2)?,
        key: r.get(3)?,
        revert_key: r.get(4)?,
        started: r.get(5)?,
        due: r.get(6)?,
        state: r.get(7)?,
        attempts: r.get(8)?,
        last_try: r.get(9)?,
        detail: r.get(10)?,
    })
}

impl Store {
    pub fn insert_timed(&self, t: &TimedRow) -> Result<i64, StoreError> {
        self.conn.execute(
            "INSERT INTO timed_actions (plan_id, actor, key, revert_key, started, due, state) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'armed')",
            (
                &t.plan_id,
                &t.actor,
                &t.key,
                &t.revert_key,
                t.started,
                t.due,
            ),
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Chiude senza ritorno le azioni in attesa su `key`, tranne `keep`.
    pub fn supersede_timed(&self, key: &str, keep: i64, detail: &str) -> Result<(), StoreError> {
        self.conn.execute(
            "UPDATE timed_actions SET state = 'reverted', detail = ?3 \
             WHERE key = ?1 AND id <> ?2 AND state = 'armed'",
            (key, keep, detail),
        )?;
        Ok(())
    }

    /// Le azioni ancora da riportare indietro, dalla scadenza più vicina.
    pub fn armed_timed(&self) -> Result<Vec<TimedRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM timed_actions WHERE state = 'armed' ORDER BY due, id"
        ))?;
        let rows = st.query_map([], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// `GET /timed`: prima quelle in corso, poi le più recenti, al più `limit`.
    pub fn timed_list(&self, limit: u32) -> Result<Vec<TimedRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM timed_actions ORDER BY state = 'armed' DESC, id DESC LIMIT ?1"
        ))?;
        let rows = st.query_map([limit], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }

    pub fn timed(&self, id: i64) -> Result<TimedRow, StoreError> {
        Ok(self.conn.query_row(
            &format!("SELECT {COLS} FROM timed_actions WHERE id = ?1"),
            [id],
            row,
        )?)
    }

    /// Esito di un tentativo di ritorno.
    pub fn note_timed_try(
        &self,
        id: i64,
        state: &str,
        ts: i64,
        detail: &str,
    ) -> Result<(), StoreError> {
        self.conn.execute(
            "UPDATE timed_actions SET state = ?2, attempts = attempts + 1, last_try = ?3, detail = ?4 \
             WHERE id = ?1 AND state = 'armed'",
            (id, state, ts, detail),
        )?;
        Ok(())
    }
}
