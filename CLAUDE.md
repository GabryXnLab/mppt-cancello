# CLAUDE.md — mppt-cancello

## Cos'è
Telemetria e controllo a distanza per il regolatore solare **MPPT AP60C 60A** (famiglia AMPINVT/PowMr/Y.Solar, RS485) tramite convertitore **Elfin-EE11A** (RS485 ↔ TCP): backend Rust (`backend/`) e front-end PWA (`frontend/`).
Italiano per testi e commit, identificatori in inglese.

## Dove sta cosa
- `backend/`: workspace Rust (`ampinvt` protocollo, `mpptd` servizio); comandi e vincoli in `backend/CLAUDE.md`.
- `frontend/`: PWA in TypeScript/Vite; dettagli in `frontend/CLAUDE.md`.
- `docs/protocollo-ampinvt.md`: comandi (B1/B2/B3, C0, D0, DF), mappe dei byte e impostazioni.
- `docs/diagnostica-2026-06.md`, `docs/diagnostica-2026-12.md`: cronologia diagnostica e cablaggio.
- `src/`: script di diagnostica/probe (Python e PowerShell).
- `deploy/`: `iris-module.toml`, vhost nginx di esempio e script di deploy.

## Vincoli
- Il protocollo **non è Modbus**: AMPINVT proprietario, 9600 8N1, checksum = somma dei byte & 0xFF, richiesta `01 B3 01 00 00 00 00 B5`.
- Mai inserire credenziali, chiavi, certificati, file `.ovpn`, IP privati reali o MAC nel repo.
- Nessun test automatico deve contattare il regolatore reale o impostare `MPPT_REGISTER`.
- Build Rust in `backend/target`.
- Windows (requisito del proprietario): il backend deve restare compilabile per Windows (codice solo Unix dietro `cfg(unix)`); stato in `docs/WINDOWS.md` (al 2026-12-23: compila e passa i test sotto wine, mai provato su Windows vero).
