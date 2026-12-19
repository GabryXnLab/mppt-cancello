use super::{Store, StoreError};

/// Una istantanea di `B2` per `GET /settings/history`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsRow {
    pub ts: i64,
    pub source: String,
    /// JSON delle impostazioni decodificate, come salvato dal poller.
    pub decoded: String,
}

impl Store {
    /// Dalla più recente; `before` esclude le istantanee da `ts` in poi (paginazione).
    pub fn settings_history(
        &self,
        limit: u32,
        before: Option<i64>,
    ) -> Result<Vec<SettingsRow>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT ts, source, decoded FROM settings_snapshots WHERE ts < ?1 \
             ORDER BY ts DESC, rowid DESC LIMIT ?2",
        )?;
        let rows = st.query_map((before.unwrap_or(i64::MAX), limit), |r| {
            Ok(SettingsRow {
                ts: r.get(0)?,
                source: r.get(1)?,
                decoded: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_is_newest_first_and_paginates_with_before() {
        let s = Store::open_in_memory().unwrap();
        for (ts, raw) in [(10, 1u8), (20, 2), (30, 3)] {
            s.save_settings_snapshot(ts, "poll", &[raw], "{}").unwrap();
        }
        let first = s.settings_history(2, None).unwrap();
        assert_eq!(first.iter().map(|r| r.ts).collect::<Vec<_>>(), [30, 20]);
        let rest = s.settings_history(2, Some(20)).unwrap();
        assert_eq!(rest.iter().map(|r| r.ts).collect::<Vec<_>>(), [10]);
    }
}
