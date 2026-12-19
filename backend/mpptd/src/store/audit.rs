//! Registro delle azioni (`actions`, ARCHITETTURA §6 punto 5): una riga per passo eseguito o fermato, solo in aggiunta.

use std::collections::HashMap;

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionRow {
    /// Assegnato dall'archivio (ignorato in inserimento).
    pub id: i64,
    pub ts: i64,
    pub plan_id: String,
    pub step: i64,
    pub actor: String,
    /// `api` o `automation`.
    pub origin: String,
    /// `command`, `write`, `clock`, `raw`.
    pub kind: String,
    pub key: String,
    pub class: String,
    pub cmd: u8,
    pub code: u8,
    pub tx_hex: String,
    pub rx_hex: Option<String>,
    pub before: Option<i64>,
    pub after: Option<i64>,
    /// Valore riletto dopo il passo (scritture).
    pub observed: Option<i64>,
    pub duration_s: Option<i64>,
    /// `applied`, `unverified`, `rejected`, `failed`, `skipped`.
    pub state: String,
    pub detail: String,
}

const COLS: &str =
    "id, ts, plan_id, step, actor, origin, kind, key, class, cmd, code, tx_hex, rx_hex, \
    before_value, after_value, observed, duration_s, state, detail";

fn row(r: &rusqlite::Row) -> rusqlite::Result<ActionRow> {
    Ok(ActionRow {
        id: r.get(0)?,
        ts: r.get(1)?,
        plan_id: r.get(2)?,
        step: r.get(3)?,
        actor: r.get(4)?,
        origin: r.get(5)?,
        kind: r.get(6)?,
        key: r.get(7)?,
        class: r.get(8)?,
        cmd: r.get(9)?,
        code: r.get(10)?,
        tx_hex: r.get(11)?,
        rx_hex: r.get(12)?,
        before: r.get(13)?,
        after: r.get(14)?,
        observed: r.get(15)?,
        duration_s: r.get(16)?,
        state: r.get(17)?,
        detail: r.get(18)?,
    })
}

impl Store {
    /// Aggiunge una riga e ne restituisce l'id.
    pub fn insert_action(&self, a: &ActionRow) -> Result<i64, StoreError> {
        self.conn.execute(
            "INSERT INTO actions (ts, plan_id, step, actor, origin, kind, key, class, cmd, code, tx_hex, rx_hex, \
             before_value, after_value, observed, duration_s, state, detail) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            rusqlite::params![
                a.ts,
                a.plan_id,
                a.step,
                a.actor,
                a.origin,
                a.kind,
                a.key,
                a.class,
                a.cmd,
                a.code,
                a.tx_hex,
                a.rx_hex,
                a.before,
                a.after,
                a.observed,
                a.duration_s,
                a.state,
                a.detail
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Le ultime `limit` righe, dalla più recente.
    pub fn actions(&self, limit: u32) -> Result<Vec<ActionRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM actions ORDER BY id DESC LIMIT ?1"
        ))?;
        let rows = st.query_map([limit], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// Una riga per id (`GET /actions/{id}`).
    pub fn action(&self, id: i64) -> Result<Option<ActionRow>, StoreError> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT {COLS} FROM actions WHERE id = ?1"))?;
        let mut rows = st.query_map([id], row)?;
        Ok(rows.next().transpose()?)
    }

    /// Le righe da `ts` in poi, dalla più vecchia (bilanci del giorno delle guardie, eventi `action.*`).
    pub fn actions_since(&self, ts: i64) -> Result<Vec<ActionRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM actions WHERE ts >= ?1 ORDER BY id"
        ))?;
        let rows = st.query_map([ts], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// Le ultime `limit` righe, dalla più recente, con filtri opzionali su `kind` e `state` (`GET /actions`).
    pub fn actions_filtered(
        &self,
        kind: Option<&str>,
        state: Option<&str>,
        limit: u32,
    ) -> Result<Vec<ActionRow>, StoreError> {
        let mut st = self.conn.prepare(&format!(
            "SELECT {COLS} FROM actions WHERE (?1 IS NULL OR kind = ?1) AND (?2 IS NULL OR state = ?2) \
             ORDER BY id DESC LIMIT ?3"
        ))?;
        let rows = st
            .query_map(rusqlite::params![kind, state, limit], row)?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    /// Contatori per le guardie: scritture `D0` partite dal regolatore da `since` (per codice e in tutto),
    /// azioni delle automazioni da `since`, ultima commutazione del carico (in tutto il registro).
    pub fn action_budget(&self, since: i64) -> Result<Budget, StoreError> {
        let mut b = Budget::default();
        let mut st = self.conn.prepare(
            "SELECT code, COUNT(*) FROM actions WHERE kind = 'write' AND ts >= ?1 \
             AND state IN ('applied', 'unverified') GROUP BY code",
        )?;
        for r in st.query_map([since], |r| Ok((r.get::<_, u8>(0)?, r.get::<_, u32>(1)?)))? {
            let (code, n) = r?;
            b.writes.insert(code, n);
            b.writes_total += n;
        }
        b.automation = self.conn.query_row(
            "SELECT COUNT(*) FROM actions WHERE origin = 'automation' AND ts >= ?1 \
             AND state IN ('applied', 'unverified')",
            [since],
            |r| r.get(0),
        )?;
        b.last_load_switch = self.conn.query_row(
            "SELECT MAX(ts) FROM actions WHERE kind = 'command' AND key IN ('load_on', 'load_off') \
             AND state IN ('applied', 'unverified')",
            [],
            |r| r.get(0),
        )?;
        Ok(b)
    }
}

/// Bilancio delle azioni per le guardie (`control::guard::State`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Budget {
    pub writes: HashMap<u8, u32>,
    pub writes_total: u32,
    pub automation: u32,
    pub last_load_switch: Option<i64>,
}
