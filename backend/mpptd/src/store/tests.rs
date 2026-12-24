use super::*;

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/history-20.jsonl"
);

#[test]
fn store_migrates_once_and_kv_roundtrips() {
    let s = Store::open_in_memory().unwrap();
    assert_eq!(s.schema_version().unwrap(), 11);
    assert_eq!(s.kv_get("a").unwrap(), None);
    s.kv_set("a", "1").unwrap();
    s.kv_set("a", "2").unwrap();
    assert_eq!(s.kv_get("a").unwrap().as_deref(), Some("2"));
}

#[test]
fn store_import_is_idempotent_and_scales() {
    let mut s = Store::open_in_memory().unwrap();
    let r = import_history(&mut s, FIXTURE).unwrap();
    assert_eq!((r.read, r.inserted, r.discarded), (20, 20, 0));
    let r = import_history(&mut s, FIXTURE).unwrap();
    assert_eq!((r.read, r.inserted, r.discarded), (20, 0, 0));
    assert_eq!(s.sample_count().unwrap(), 20);
    let (v, t): (i64, i64) = s
        .conn()
        .query_row(
            "SELECT batt_cv, total_wh FROM samples WHERE ts = 1796742394",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((v, t), (1280, 101885));
}

#[test]
fn store_import_discards_malformed_lines() {
    let dir = std::env::temp_dir().join(format!("mpptd-store-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("h.jsonl");
    std::fs::write(&f, "{\"ts\": 1, \"bad\n{\"ts\": 2}\n\n").unwrap();
    let mut s = Store::open_in_memory().unwrap();
    let r = import_history(&mut s, &f).unwrap();
    assert_eq!((r.read, r.inserted, r.discarded), (2, 0, 2));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn store_settings_snapshot_only_on_change() {
    let s = Store::open_in_memory().unwrap();
    assert!(s.save_settings_snapshot(1, "poll", &[1, 2], "{}").unwrap());
    assert!(!s.save_settings_snapshot(2, "poll", &[1, 2], "{}").unwrap());
    assert!(s
        .save_settings_snapshot(3, "external", &[1, 3], "{}")
        .unwrap());
}

#[test]
fn store_wal_file_and_reopen() {
    let dir = std::env::temp_dir().join(format!("mpptd-wal-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("m.sqlite");
    Store::open(&p).unwrap().kv_set("k", "v").unwrap();
    let s = Store::open(&p).unwrap();
    assert_eq!(s.schema_version().unwrap(), 11);
    assert_eq!(s.kv_get("k").unwrap().as_deref(), Some("v"));
    drop(s); // Windows non cancella un archivio ancora aperto.
    std::fs::remove_dir_all(dir).unwrap();
}
