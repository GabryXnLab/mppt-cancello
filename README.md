# README — mppt-cancello

Telemetria e controllo a distanza per il regolatore solare **MPPT AP60C 60A** (famiglia AMPINVT/PowMr/Y.Solar, RS485) tramite convertitore seriale-Ethernet **Elfin-EE11A**.

## Componenti

- `backend/`: workspace Rust con:
  - `ampinvt`: codec del protocollo proprietario AMPINVT (frame, decodifica, registri, simulatore);
  - `mpptd`: demone TCP/HTTP con archivio SQLite, API REST/SSE, automazioni (regole, macro, script), profili, autenticazione JWT ES256 (JWKS) e notifiche (Telegram, ntfy).
- `frontend/`: web app PWA (TypeScript/Vite) per telemetria, storico, controllo, regole e diagnostica del collegamento.
- `docs/`: documentazione del protocollo AMPINVT, note diagnostiche e schema di cablaggio RS485.
- `deploy/`: manifesto container/modulo (`iris-module.toml`), esempi di configurazione e vhost nginx.
- `src/`: script di diagnostica e probe seriali/TCP (Python e PowerShell).

## Build e verifica

```bash
# Backend Rust
cd backend
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Verifica completa del backend (con target in backend/target)
backend/scripts/verifica.sh

# Front-end
cd frontend
pnpm install --frozen-lockfile
pnpm build
```

## Protocollo e sicurezza

- Il protocollo AMPINVT **non è Modbus** (9600 8N1, checksum somma byte `& 0xFF`). Vedi `docs/protocollo-ampinvt.md`.
- Nessuna credenziale, chiave, certificato o configurazione privata deve essere committata nel repository.
