//! Script (`scripts`, JSON già validato da `auto::script`). I loro giri stanno in `rule_runs` con `rule_id = script:<id>`.

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptRow {
    pub id: String,
    pub json: String,
    /// Solo gli script accesi girano nel motore delle regole.
    pub enabled: bool,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<ScriptRow> {
    Ok(ScriptRow {
        id: r.get(0)?,
        json: r.get(1)?,
        enabled: r.get(2)?,
    })
}

impl Store {
    pub fn upsert_script(&self, id: &str, json: &str, enabled: bool) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO scripts (id, json, enabled) VALUES (?1, ?2, ?3) \
             ON CONFLICT (id) DO UPDATE SET json = excluded.json, enabled = excluded.enabled",
            (id, json, enabled),
        )?;
        Ok(())
    }

    /// Crea lo script solo se manca (`true` se creata).
    pub fn insert_script_if_absent(
        &self,
        id: &str,
        json: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "INSERT OR IGNORE INTO scripts (id, json, enabled) VALUES (?1, ?2, ?3)",
            (id, json, enabled),
        )? == 1)
    }

    /// `true` se lo script esisteva. I giri restano: sono storia.
    pub fn delete_script(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM scripts WHERE id = ?1", [id])?
            == 1)
    }

    /// `true` se lo script esisteva.
    pub fn set_script_enabled(&self, id: &str, enabled: bool) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "UPDATE scripts SET enabled = ?2 WHERE id = ?1",
            (id, enabled),
        )? == 1)
    }

    pub fn script_row(&self, id: &str) -> Result<Option<ScriptRow>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT id, json, enabled FROM scripts WHERE id = ?1")?;
        let mut rows = st.query_map([id], row)?;
        Ok(rows.next().transpose()?)
    }

    pub fn scripts(&self) -> Result<Vec<ScriptRow>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT id, json, enabled FROM scripts ORDER BY id")?;
        let rows = st.query_map([], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }
}
