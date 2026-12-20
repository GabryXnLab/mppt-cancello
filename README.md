<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.svg">
    <img src="docs/readme/banner-light.svg" width="100%" alt="MPPT Cancello — Energia solare sotto controllo, ovunque">
  </picture>
</p>

<p align="center">
  <img alt="Backend Rust" src="https://img.shields.io/badge/Backend-Rust-FFB800?style=for-the-badge&logo=rust&logoColor=050506&labelColor=0B0C0F">
  <img alt="Web App PWA" src="https://img.shields.io/badge/App-PWA%20Installabile-34D399?style=for-the-badge&labelColor=0B0C0F">
  <img alt="Protocollo AMPINVT" src="https://img.shields.io/badge/Protocollo-AMPINVT%20RS485-0B0C0F?style=for-the-badge&color=2A2E3A&labelColor=0B0C0F">
  <img alt="Collegamento TCP" src="https://img.shields.io/badge/Link-Elfin--EE11A%20TCP-0B0C0F?style=for-the-badge&color=1F2937&labelColor=0B0C0F">
</p>

<h3 align="center">
  Monitora e comanda batterie solari e carico del cancello da remoto, direttamente dal telefono.<br>
  Telemetria live, storico, automazioni, controllo sicuro e avvisi in tempo reale.
</h3>

<p align="center">
  <a href="#cosa-puoi-fare"><b>Cosa puoi fare</b></a> ·
  <a href="#come-funziona"><b>Come funziona</b></a> ·
  <a href="#avvio-rapido"><b>Avvio rapido</b></a> ·
  <a href="#domande-frequenti"><b>Domande frequenti</b></a> ·
  <a href="#per-chi-sviluppa"><b>Sviluppatori</b></a>
</p>

---

## Cosa puoi fare

- **☀️ Telemetria live PV, Batteria e LOAD** — Segui in tempo reale tensioni, correnti, potenze e fasi di carica (`bulk`, `absorb`, `float`, `night`) tramite stream SSE, con indicazione chiara dell'età del dato e degli stati `stale` o offline.
- **📈 Storico e oscilloscopio multi-traccia** — Esplora i dati salvati in SQLite con grafici Canvas 2D interattivi, scrubbing touch, nastro della giornata solare, evidenziazione esplicita dei buchi di collegamento e metriche di salute batteria.
- **🛡️ Controllo remoto sicuro con interblocco** — Ogni modifica alle impostazioni del regolatore passa per un flusso guidato **piano → conferma → esito**, distinguendo sempre `applied`, `unverified`, `rejected` e `failed`. Poiché router 4G e convertitore Elfin sono alimentati dall'uscita `LOAD`, lo spegnimento remoto dell'uscita DC è bloccato per scelta nel backend.
- **⚙️ Automazioni, regole, macro e script Rhai** — Crea regole (`Trigger → Condizioni → Azioni`) con simulazione dry-run e replay, macro sequenziali con attese e verifiche (`wait`/`expect`), script Rhai in laboratorio editor e profili comparativi rispetto alla baseline.
- **🔔 Avvisi in tempo reale su Telegram e ntfy** — Ricevi notifiche istantanee su anomalie, soglie di tensione e stato del collegamento, con feed incidenti per severità, conteggio degli avvisi soppressi e verifica rapida dei canali.
- **📱 PWA installabile su telefono** — Interfaccia *Monolite Fotovoltaico* mobile-first in nero OLED, pensata per restare leggera e fluida a 60 fps, installabile nella schermata Home con cache offline per consultare gli ultimi dati anche senza campo.
- **🔐 Sicurezza JWT ES256 e ruoli** — Autenticazione tramite JWT ES256 (JWKS), supporto `aal2`/TOTP, gestione accessi con ruoli distinti e token dedicati con rivelazione one-shot, oltre a registro azioni completo con decodifica esadecimale TX/RX.

---

## Come funziona

```mermaid
flowchart LR
    PV["Pannelli Solari"] --> MPPT["MPPT AP60C 60A"]
    MPPT <-->|"RS485 (9600 8N1)"| ELFIN["Elfin-EE11A"]
    ELFIN <-->|"TCP"| DAEMON["mpptd (Rust + SQLite)"]
    DAEMON <-->|"REST / SSE + JWT ES256"| PWA["PWA sul telefono"]
```

- **`ampinvt`** implementa il codec puro del protocollo proprietario AMPINVT (frame, decodifica registri, validazione e simulatore).
- **`mpptd`** gestisce il collegamento TCP con Elfin-EE11A, lo storico SQLite, le API REST/SSE, il motore di regole/macro/Rhai, le notifiche Telegram/ntfy e la sicurezza JWT ES256.
- **La PWA** (Preact + Signals + Vite + TypeScript) presenta telemetria, oscilloscopio, diagnostica RS485 e comandi sicuri con una veste pensata per uso quotidiano su smartphone.

---

## Avvio rapido

### Backend Rust (`ampinvt` e `mpptd`)

```bash
cd backend
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Verifica completa (fmt, clippy -D warnings, test con target in backend/target)
./scripts/verifica.sh
```

Per provare l'app senza collegarti al regolatore reale è disponibile la **modalità demo** con simulatore interno accelerato (×600, un giorno in 144 s):

```bash
cd backend
cargo run -p mpptd -- serve --demo
```

La demo ascolta su `http://127.0.0.1:8000` di default, usa un archivio SQLite temporaneo ricreato a ogni avvio e stampa il token dimostrativo all'avvio.

### Front-end PWA

```bash
cd frontend
pnpm install --frozen-lockfile

# Dev server collegato alla demo locale
VITE_API_TARGET=http://127.0.0.1:8000 pnpm dev

# Controllo tipi, test e build di produzione
pnpm typecheck
pnpm test
pnpm build
```

---

## Domande frequenti

<details>
<summary><b>Il protocollo del regolatore è Modbus?</b></summary>
<br>
No. I regolatori della famiglia AMPINVT usano un protocollo proprietario seriale <b>9600 8N1</b> con checksum pari alla somma dei byte <code>&amp; 0xFF</code> (ad esempio la richiesta di lettura stato <code>01 B3 01 00 00 00 00 B5</code>). Tutti i dettagli di frame, comandi (<code>B1/B2/B3</code>, <code>C0</code>, <code>D0</code>, <code>DF</code>) e mappe byte sono documentati in <a href="docs/protocollo-ampinvt.md">docs/protocollo-ampinvt.md</a>.
</details>

<details>
<summary><b>Funziona anche senza hardware collegato?</b></summary>
<br>
Sì. Avviando <code>mpptd serve --demo</code> viene attivato un simulatore interno nel processo stesso, su loopback a porta effimera e senza mai toccare la porta reale <code>2502</code>. Il front-end e i test lavorano interamente contro la demo: nessun test automatico contatta il regolatore fisico.
</details>

<details>
<summary><b>Come sono protetti i comandi remoti?</b></summary>
<br>
Ogni comando passa da autenticazione <b>JWT ES256 (JWKS)</b> con controllo ruoli (e supporto <code>aal2</code> per le operazioni sensibili) e segue il flusso <b>piano → conferma → esito</b>. Inoltre il backend blocca per sicurezza i comandi pericolosi e mantiene un interblocco su <code>LOAD</code> per evitare di spegnere il router 4G e l'Elfin-EE11A che tengono vivo il collegamento remoto.
</details>

<details>
<summary><b>Che regolatori supporta?</b></summary>
<br>
Il progetto è nato e verificato sul regolatore solare <b>MPPT AP60C 60A</b> della famiglia <b>AMPINVT / PowMr / Y.Solar</b> collegato via RS485 tramite convertitore seriale-Ethernet <b>Elfin-EE11A</b>.
</details>

---

## Per chi sviluppa

<details>
<summary><b>Struttura del repository</b></summary>
<br>

- `backend/` — Workspace Rust con due crate:
  - `ampinvt`: codec del protocollo proprietario AMPINVT e simulatore (nessuna dipendenza dal regolatore reale).
  - `mpptd`: demone TCP/HTTP con SQLite, API REST/SSE, automazioni (regole, macro, script Rhai), profili, JWT ES256 e notifiche Telegram/ntfy.
  - `scripts/verifica.sh`: controllo completo (`fmt`, `clippy -D warnings`, `cargo test --workspace`).
- `frontend/` — Web app PWA (Preact, `@preact/signals`, Vite 6, TypeScript strict, CSS Modules, `vite-plugin-pwa`). Il linguaggio visivo è descritto in [frontend/DESIGN.md](frontend/DESIGN.md).
- `docs/` — [protocollo-ampinvt.md](docs/protocollo-ampinvt.md), [diagnostica-2026-06.md](docs/diagnostica-2026-06.md), [diagnostica-2026-12.md](docs/diagnostica-2026-12.md), [contratto-hestia-2026-12-13.md](docs/contratto-hestia-2026-12-13.md) e schema cablaggio RS485.
- `deploy/` — Manifesto container/modulo (`iris-module.toml`), unit systemd di esempio, vhost nginx e script `pubblica-frontend.sh`.
- `src/` — Script di diagnostica e probe seriali/TCP (Python e PowerShell).

</details>

<details>
<summary><b>Verifica automatica e sicurezza delle credenziali</b></summary>
<br>

```bash
# Verifica completa del backend (rifiuta di partire se MPPT_REGISTER è impostato)
backend/scripts/verifica.sh

# Verifica front-end
cd frontend && pnpm typecheck && pnpm test && pnpm build
```

Vincoli di sicurezza del repository:

- Mai impostare `MPPT_REGISTER` né contattare la porta reale `2502` nei test automatici.
- Nessuna credenziale, chiave privata, certificato, file `.ovpn`, IP privato reale o MAC deve essere committato nel repository.
- La chiave anon di Hestia per il front-end viene iniettata solo in fase di build (`VITE_HESTIA_ANON_KEY`).

</details>

---

<sub>
  <strong>MPPT Cancello</strong> · Telemetria e controllo remoto per regolatore solare MPPT AP60C (AMPINVT / RS485).<br>
  Nessun file di licenza pubblica è attualmente presente nel repository (<code>UNLICENSED</code> nel workspace Cargo).
</sub>
