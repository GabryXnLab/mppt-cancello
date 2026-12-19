//! Accessi: ruoli per `sub` di Hestia (`members`) e token macchina (`tokens`, solo l'hash SHA-256).

use rusqlite::OptionalExtension;

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub sub: String,
    pub role: String,
    pub label: Option<String>,
    pub added_by: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenInfo {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub created_by: String,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub last_used: Option<i64>,
}

const TOKEN_COLS: &str = "id, name, role, created_by, created_at, expires_at, last_used";

fn token_row(r: &rusqlite::Row) -> rusqlite::Result<TokenInfo> {
    Ok(TokenInfo {
        id: r.get(0)?,
        name: r.get(1)?,
        role: r.get(2)?,
        created_by: r.get(3)?,
        created_at: r.get(4)?,
        expires_at: r.get(5)?,
        last_used: r.get(6)?,
    })
}

impl Store {
    pub fn member_role(&self, sub: &str) -> Result<Option<String>, StoreError> {
        Ok(self
            .conn
            .query_row("SELECT role FROM members WHERE sub = ?1", [sub], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn members(&self) -> Result<Vec<Member>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT sub, role, label, added_by, added_at FROM members ORDER BY added_at, sub",
        )?;
        let rows = st.query_map([], |r| {
            Ok(Member {
                sub: r.get(0)?,
                role: r.get(1)?,
                label: r.get(2)?,
                added_by: r.get(3)?,
                added_at: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn member_put(&self, m: &Member) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO members (sub, role, label, added_by, added_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(sub) DO UPDATE SET role = ?2, label = ?3, added_by = ?4, added_at = ?5",
            (&m.sub, &m.role, &m.label, &m.added_by, m.added_at),
        )?;
        Ok(())
    }

    /// `true` se c'era.
    pub fn member_remove(&self, sub: &str) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM members WHERE sub = ?1", [sub])?
            > 0)
    }

    pub fn token_insert(
        &self,
        name: &str,
        role: &str,
        hash: &str,
        created_by: &str,
        now: i64,
        expires_at: Option<i64>,
    ) -> Result<i64, StoreError> {
        self.conn.execute(
            "INSERT INTO tokens (name, role, hash, created_by, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            (name, role, hash, created_by, now, expires_at),
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Il token dell'hash, se non è scaduto; ne annota l'ultimo uso.
    pub fn token_by_hash(&self, hash: &str, now: i64) -> Result<Option<TokenInfo>, StoreError> {
        let t = self
            .conn
            .query_row(
                &format!(
                    "SELECT {TOKEN_COLS} FROM tokens WHERE hash = ?1
                     AND (expires_at IS NULL OR expires_at > ?2)"
                ),
                (hash, now),
                token_row,
            )
            .optional()?;
        if let Some(t) = &t {
            self.conn.execute(
                "UPDATE tokens SET last_used = ?2 WHERE id = ?1",
                (t.id, now),
            )?;
        }
        Ok(t)
    }

    pub fn tokens(&self) -> Result<Vec<TokenInfo>, StoreError> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT {TOKEN_COLS} FROM tokens ORDER BY id"))?;
        let rows = st.query_map([], token_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// `true` se c'era.
    pub fn token_remove(&self, id: i64) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("DELETE FROM tokens WHERE id = ?1", [id])?
            > 0)
    }
}
