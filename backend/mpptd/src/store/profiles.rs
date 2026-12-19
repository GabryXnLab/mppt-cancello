//! Profili (`profiles`, ARCHITETTURA §4): nome e valori del registro; la validazione sta in `control::profile`.

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileRow {
    pub id: String,
    pub name: String,
    /// Oggetto JSON chiave del registro → valore.
    pub values_json: String,
    pub updated_at: i64,
    pub updated_by: String,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<ProfileRow> {
    Ok(ProfileRow {
        id: r.get(0)?,
        name: r.get(1)?,
        values_json: r.get(2)?,
        updated_at: r.get(3)?,
        updated_by: r.get(4)?,
    })
}

const COLS: &str = "id, name, values_json, updated_at, updated_by";

impl Store {
    pub fn upsert_profile(&self, p: &ProfileRow) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO profiles (id, name, values_json, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, values_json = excluded.values_json, \
             updated_at = excluded.updated_at, updated_by = excluded.updated_by",
            (&p.id, &p.name, &p.values_json, p.updated_at, &p.updated_by),
        )?;
        Ok(())
    }

    /// Crea il profilo solo se manca (`true` se creato).
    pub fn insert_profile_if_absent(&self, p: &ProfileRow) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "INSERT OR IGNORE INTO profiles (id, name, values_json, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5)",
            (&p.id, &p.name, &p.values_json, p.updated_at, &p.updated_by),
        )? == 1)
    }

    /// `true` se il profilo esisteva.
    pub fn delete_profile(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM profiles WHERE id = ?1", [id])?
            == 1)
    }

    pub fn profile(&self, id: &str) -> Result<Option<ProfileRow>, StoreError> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT {COLS} FROM profiles WHERE id = ?1"))?;
        let mut rows = st.query_map([id], row)?;
        Ok(rows.next().transpose()?)
    }

    pub fn profiles(&self) -> Result<Vec<ProfileRow>, StoreError> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT {COLS} FROM profiles ORDER BY id"))?;
        let rows = st.query_map([], row)?.collect::<Result<_, _>>()?;
        Ok(rows)
    }
}
