//! Regole (`rules`, JSON già validato da `auto::rules`) e storia dei giri (`rule_runs`, ARCHITETTURA §8).

use super::{Store, StoreError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleRow {
    pub id: String,
    pub json: String,
    pub enabled: bool,
}

/// Un giro con esito diverso da «niente»: decisione, spiegazione e righe di `actions` prodotte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunRow {
    pub id: i64,
    pub ts: i64,
    pub rule_id: String,
    /// `fire`, `resolve`, `held`.
    pub decision: String,
    pub detail: String,
    pub action_ids: Vec<i64>,
}

impl Store {
    pub fn upsert_rule(&self, id: &str, json: &str, enabled: bool) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO rules (id, json, enabled) VALUES (?1, ?2, ?3) \
             ON CONFLICT (id) DO UPDATE SET json = excluded.json, enabled = excluded.enabled",
            (id, json, enabled),
        )?;
        Ok(())
    }

    /// `true` se la regola esisteva. I giri restano: sono storia.
    pub fn delete_rule(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self.conn.execute("DELETE FROM rules WHERE id = ?1", [id])? == 1)
    }

    /// `true` se la regola esisteva.
    pub fn set_rule_enabled(&self, id: &str, enabled: bool) -> Result<bool, StoreError> {
        Ok(self
            .conn
            .execute("UPDATE rules SET enabled = ?2 WHERE id = ?1", (id, enabled))?
            == 1)
    }

    /// Crea la regola solo se manca (`true` se creata).
    pub fn insert_rule_if_absent(
        &self,
        id: &str,
        json: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        Ok(self.conn.execute(
            "INSERT OR IGNORE INTO rules (id, json, enabled) VALUES (?1, ?2, ?3)",
            (id, json, enabled),
        )? == 1)
    }

    pub fn rule(&self, id: &str) -> Result<Option<RuleRow>, StoreError> {
        Ok(self.rules()?.into_iter().find(|r| r.id == id))
    }

    pub fn rules(&self) -> Result<Vec<RuleRow>, StoreError> {
        let mut st = self
            .conn
            .prepare("SELECT id, json, enabled FROM rules ORDER BY id")?;
        let rows = st
            .query_map([], |r| {
                Ok(RuleRow {
                    id: r.get(0)?,
                    json: r.get(1)?,
                    enabled: r.get(2)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }

    pub fn insert_rule_run(&self, r: &RunRow) -> Result<i64, StoreError> {
        let ids = r
            .action_ids
            .iter()
            .map(i64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        self.conn.execute(
            "INSERT INTO rule_runs (ts, rule_id, decision, detail, action_ids) VALUES (?1, ?2, ?3, ?4, ?5)",
            (r.ts, &r.rule_id, &r.decision, &r.detail, ids),
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Gli ultimi `limit` giri di una regola, dal più recente.
    pub fn rule_runs(&self, rule_id: &str, limit: u32) -> Result<Vec<RunRow>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT id, ts, rule_id, decision, detail, action_ids FROM rule_runs \
             WHERE rule_id = ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = st
            .query_map((rule_id, limit), |r| {
                let ids: String = r.get(5)?;
                Ok(RunRow {
                    id: r.get(0)?,
                    ts: r.get(1)?,
                    rule_id: r.get(2)?,
                    decision: r.get(3)?,
                    detail: r.get(4)?,
                    action_ids: ids.split(',').filter_map(|x| x.parse().ok()).collect(),
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }
}
