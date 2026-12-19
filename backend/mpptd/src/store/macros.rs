//! Macro (`macros`, JSON già validato da `auto::macros`). I loro giri stanno in `rule_runs` con `rule_id = macro:<id>`.

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MacroRow {
    pub id: String,
    pub json: String,
    /// Conta solo per l'avvio da una regola: l'avvio a mano passa comunque da ruolo e conferme.
    pub enabled: bool,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<MacroRow> {
    Ok(MacroRow {
        id: r.get(0)?,
        json: r.get(1)?,
        enabled: r.get(2)?,
    })
}

impl Store {
    pub fn upsert_macro(&self, id: &str, json: &str, enabled: bool) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO macros (id, json, enabled) VALUES (?1, ?2, ?3) \
             ON CONFLICT (id) DO UPDATE SET json = excluded.json, enabled = excluded.enabled",
            (id, json, enabled),
        )?;
        Ok(())
    }

    /// Crea la macro solo se manca (`true` se creata).
    pub fn insert_macro_if_absent(
        &self,
        id: &str,
        json: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "INSERT OR IGNORE INTO macros (id, json, enabled) VALUES (?1, ?2, ?3)",
            (id, json, enabled),
        )? == 1)
    }

    /// `true` se la macro esisteva. I giri restano: sono storia.
    pub fn delete_macro(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM macros WHERE id = ?1", [id])?
            == 1)
    }

    /// `true` se la macro esisteva.
    pub fn set_macro_enabled(&self, id: &str, enabled: bool) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "UPDATE macros SET enabled = ?2 WHERE id = ?1",
            (id, enabled),
        )? == 1)
    }

    pub fn macro_row(&self, id: &str) -> Result<Option<MacroRow>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT id, json, enabled FROM macros WHERE id = ?1")?;
        let mut rows = st.query_map([id], row)?;
        Ok(rows.next().transpose()?)
    }

    pub fn macros(&self) -> Result<Vec<MacroRow>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT id, json, enabled FROM macros ORDER BY id")?;
        let rows = st.query_map([], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }
}
