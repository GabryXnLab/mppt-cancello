# CLAUDE.md — backend (`mpptd`)

Workspace Rust: `ampinvt` (protocollo, puro) e `mpptd` (servizio). Contratto: `../handoff/backend/ARCHITETTURA.md`.

## Comandi
- `scripts/verifica.sh`: fmt, clippy `-D warnings`, test del workspace (`tachys prova` se installato, altrimenti `cargo test`), schema; `--full` esegue tutti i test senza cache. Rifiuta di partire con `MPPT_REGISTER` nell'ambiente.
- `cargo test -p ampinvt frame` (un modulo), `cargo run -p mpptd -- <sottocomando>`.

## Modalità demo (fase UI)
`mpptd serve --demo [--http a:p] [--db <file con «demo» nel nome>] [--tz zona]` (nessun `MPPT_CODE`): simulatore a tempo accelerato (×600, un giorno in 144 s, parte alle 12:00) nello stesso processo, collegato a un listener interno su loopback a porta effimera (senza TLS, mai 2502); poller a 2 s (1 s live). Archivio `/data/demo.sqlite` ricreato a ogni avvio. Token fisso `mppt_demo-solo-dimostrazione` (operator; esiste solo nell'archivio demo) e, solo con `--demo`, `mppt_demo-admin-solo-dimostrazione` (utente admin con accesso recente e aal2, be-84). HTTP su `127.0.0.1:8000` di default; stampa `listening http=… demo=1 token=…`. Rifiuta `--elfin`, `--hestia-issuer`, `--jwks-url`, `--admin-sub`, `--audience` e un `--db` senza «demo» nel nome. Prova: `scripts/prova.sh demo`.

## Vincoli
- **Mai la porta 2502 vera nei test** (solo porte effimere e un codice di registrazione di prova) e mai `MPPT_REGISTER` nell'ambiente: un comando sbagliato spegne il cancello.
- Nessun codice che invii `DE`, `D0 11`, `D0 0A` né indirizzi diversi da 1: il codec non li deve poter rappresentare.
- Disco: un solo `backend/target` (`CARGO_TARGET_DIR` lo fissano `verifica.sh` e `scripts/agent/verify.sh`), niente incrementale (config di build-kit in `~/.cargo/config.toml`), soglia 15 GB liberi.
- Dipendenze: versioni e API da Context7 prima di scrivere codice che le usa.
