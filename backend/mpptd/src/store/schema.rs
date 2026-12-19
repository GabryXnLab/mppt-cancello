use rusqlite::Connection;

/// Migrazioni in ordine: l'indice + 1 è la versione. Mai modificarne una già pubblicata.
const MIGRATIONS: [&str; 11] = [
    "
CREATE TABLE samples (
    ts INTEGER PRIMARY KEY,
    pv_dv INTEGER NOT NULL, batt_cv INTEGER NOT NULL, charge_ca INTEGER NOT NULL,
    temp_int_dc INTEGER NOT NULL, temp_batt_dc INTEGER NOT NULL,
    today_wh INTEGER NOT NULL, total_wh INTEGER NOT NULL,
    alarms INTEGER NOT NULL, charge INTEGER NOT NULL, outputs INTEGER NOT NULL,
    raw BLOB
);
CREATE TABLE settings_snapshots (
    ts INTEGER NOT NULL, source TEXT NOT NULL, raw BLOB NOT NULL, decoded TEXT NOT NULL
);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
",
    "
CREATE TABLE rollup_1m (t INTEGER PRIMARY KEY,
    n INTEGER NOT NULL,
    batt_min INTEGER NOT NULL, batt_max INTEGER NOT NULL, batt_sum INTEGER NOT NULL,
    charge_min INTEGER NOT NULL, charge_max INTEGER NOT NULL, charge_sum INTEGER NOT NULL,
    pv_min INTEGER NOT NULL, pv_max INTEGER NOT NULL, pv_sum INTEGER NOT NULL,
    temp_batt_min INTEGER NOT NULL, temp_batt_max INTEGER NOT NULL, temp_batt_sum INTEGER NOT NULL,
    last_total_wh INTEGER NOT NULL,
    secs_night INTEGER NOT NULL, secs_bulk INTEGER NOT NULL, secs_absorb INTEGER NOT NULL,
    secs_float INTEGER NOT NULL, secs_blocked INTEGER NOT NULL);
CREATE TABLE rollup_1h (t INTEGER PRIMARY KEY,
    n INTEGER NOT NULL,
    batt_min INTEGER NOT NULL, batt_max INTEGER NOT NULL, batt_sum INTEGER NOT NULL,
    charge_min INTEGER NOT NULL, charge_max INTEGER NOT NULL, charge_sum INTEGER NOT NULL,
    pv_min INTEGER NOT NULL, pv_max INTEGER NOT NULL, pv_sum INTEGER NOT NULL,
    temp_batt_min INTEGER NOT NULL, temp_batt_max INTEGER NOT NULL, temp_batt_sum INTEGER NOT NULL,
    last_total_wh INTEGER NOT NULL,
    secs_night INTEGER NOT NULL, secs_bulk INTEGER NOT NULL, secs_absorb INTEGER NOT NULL,
    secs_float INTEGER NOT NULL, secs_blocked INTEGER NOT NULL);
CREATE TABLE days (
    date TEXT PRIMARY KEY, energy_wh INTEGER NOT NULL,
    batt_min_cv INTEGER NOT NULL, batt_max_cv INTEGER NOT NULL, night_min_cv INTEGER,
    peak_charge_ca INTEGER NOT NULL, peak_pv_dv INTEGER NOT NULL,
    secs_night INTEGER NOT NULL, secs_bulk INTEGER NOT NULL, secs_absorb INTEGER NOT NULL,
    secs_float INTEGER NOT NULL, secs_blocked INTEGER NOT NULL, secs_load_off INTEGER NOT NULL,
    first_charge_ts INTEGER, first_float_ts INTEGER,
    gaps INTEGER NOT NULL, gap_secs INTEGER NOT NULL
);
",
    "
CREATE TABLE members (
    sub TEXT PRIMARY KEY, role TEXT NOT NULL, label TEXT, added_by TEXT NOT NULL, added_at INTEGER NOT NULL
);
CREATE TABLE tokens (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, last_used INTEGER
);
",
    "
CREATE TABLE actions (
    id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, plan_id TEXT NOT NULL, step INTEGER NOT NULL,
    actor TEXT NOT NULL, origin TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
    class TEXT NOT NULL, cmd INTEGER NOT NULL, code INTEGER NOT NULL,
    tx_hex TEXT NOT NULL, rx_hex TEXT, before_value INTEGER, after_value INTEGER, observed INTEGER,
    duration_s INTEGER, state TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE INDEX actions_ts ON actions (ts);
",
    "
CREATE TABLE timed_actions (
    id INTEGER PRIMARY KEY, plan_id TEXT NOT NULL, actor TEXT NOT NULL, key TEXT NOT NULL,
    revert_key TEXT NOT NULL, started INTEGER NOT NULL, due INTEGER NOT NULL, state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, last_try INTEGER, detail TEXT NOT NULL DEFAULT ''
);
",
    "
CREATE TABLE alerts (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL, state TEXT NOT NULL, priority TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, opened_at INTEGER NOT NULL, last_sent INTEGER NOT NULL,
    resolved_at INTEGER, repeats INTEGER NOT NULL, suppressed INTEGER NOT NULL
);
CREATE UNIQUE INDEX alerts_open_key ON alerts (key) WHERE state = 'open';
",
    "
CREATE TABLE rules (id TEXT PRIMARY KEY, json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE rule_runs (
    id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, rule_id TEXT NOT NULL, decision TEXT NOT NULL,
    detail TEXT NOT NULL, action_ids TEXT NOT NULL
);
CREATE INDEX rule_runs_rule ON rule_runs (rule_id, ts);
",
    "
CREATE TABLE profiles (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, values_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
);
",
    "
CREATE TABLE macros (id TEXT PRIMARY KEY, json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0);
",
    "
CREATE TABLE scripts (id TEXT PRIMARY KEY, json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0);
",
    "
ALTER TABLE alerts ADD COLUMN acked_at INTEGER;
ALTER TABLE alerts ADD COLUMN acked_by TEXT;
",
];

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")?;
    let current: u32 = conn.query_row(
        "SELECT coalesce(max(version), 0) FROM schema_version",
        [],
        |r| r.get(0),
    )?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        conn.execute_batch(&format!(
            "BEGIN; {sql} INSERT INTO schema_version VALUES ({}); COMMIT;",
            i + 1
        ))?;
    }
    Ok(())
}
