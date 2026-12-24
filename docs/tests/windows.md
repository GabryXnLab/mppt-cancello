# Prove su Windows vero

PC `bonini-net` (Windows 10 LTSC 1809), 2026-12-23, `x86_64-pc-windows-gnu` compilato su ohos.
Comando: `~/.claude/skills/ottimizza-claude/kit/prova-windows.sh <worktree> -- --manifest-path backend/Cargo.toml`.

Commit f64fd65: `ampinvt` **36 verdi, 0 rossi**. Escluso: vedi `scripts/agent/prova-windows.skip`.

**`mpptd` non compila per Windows**, quindi non è provato:
- `mpptd/src/link/tls.rs:55-60` (e `tls/tests.rs:77`): permessi del file della chiave con `std::os::unix`. Su Windows serve una
  protezione equivalente (ACL), non la sola rimozione del controllo.
- `mpptd/src/serve.rs:27`: `tokio::signal::unix` per l'arresto.

## Aggiornamento 2026-12-24
Il blocco «mpptd non compila» sopra è risolto (cfg(unix) su SIGTERM e permessi 0600, `docs/WINDOWS.md`): compila e passa 252 test sotto wine,
ma `mpptd` su Windows vero resta **non provato** (nuova prova da fare con lo stesso comando).
