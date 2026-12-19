# CLAUDE.md — frontend (PWA del cancello)

Web app di `mpptd`, progettata e scritta da **Antigravity**.
Brief e contratto: `../handoff/frontend/` (`README.md`, `SEZIONI.md`, `CONTRATTO.md`).
Linguaggio visivo e regole anti-ripetizione: `DESIGN.md`.

## Stack e struttura
- **Stack**: Preact + `@preact/signals` + Vite 6 + TypeScript (`strict`) + CSS Modules + `vite-plugin-pwa` (Workbox).
  Scelto per restare ben sotto i 150 KB gzip iniziali e garantire 60 fps su telefono di fascia media (CPU ×4).
- **Struttura**:
  - `src/styles/` — token di design (`tokens.css`) e base globale (`base.css`)
  - `src/core/api/` — client tipizzato da `../backend/schema/api.d.ts`, stream SSE via `fetch`, client Hestia
  - `src/core/auth/` — stato autenticazione, ruoli, `aal2`, token demo/macchina
  - `src/core/state/` — stato globale live, decodifica bit B3, età del dato, `stale`, cache offline
  - `src/core/plan/` — motore trasversale `piano → conferma → esito` (`PlanSheet`)
  - `src/core/pwa/` — service worker, installazione PWA, preferenze locali
  - `src/shell/` — guscio app (barra stato, dock mobile, hub navigazione, rail desktop, stati globali)
  - `src/sections/<nome>/` — una cartella indipendente per sezione (caricata in lazy chunk)
  - `scripts/` — banco di prova condiviso (`capture.py` screenshot 390/1440 px, `perf.py` FPS con CPU ×4)

## Comandi
```bash
# Installazione
cd frontend && pnpm install

# Dev server con proxy /api verso la demo (default http://100.64.0.1:8143)
cd frontend && pnpm dev
# Per usare la demo locale: VITE_API_TARGET=http://127.0.0.1:8000 pnpm dev

# Controllo tipi e build di produzione
cd frontend && pnpm typecheck
cd frontend && pnpm build

# Test in Node del client Hestia, delle attestazioni JWT e della demo conforme alle risposte registrate
cd frontend && pnpm test
# Contratto con un Hestia usa e getta (compila ~/repos/hestia; --registra rigenera src/sections/access/hestia-registrate.json)
frontend/scripts/contratto-hestia.sh [--registra]

# Banco di prova (con dev server o preview attivo su 127.0.0.1:5173)
python3 scripts/capture.py --url http://127.0.0.1:5173 --route /adesso --out /tmp/shots/now --states real,empty,loading,error,stale
python3 scripts/perf.py --url http://127.0.0.1:5173 --route /adesso --duration 4 --throttle 4
```
- Pubblicazione: `../deploy/pubblica-frontend.sh frontend/dist` (sudo, `/var/www/cancello`).

## Vincoli
- Si sviluppa e si prova **solo contro la demo** (`../handoff/frontend/CONTRATTO.md` §Demo): mai la porta 2502, mai
  `MPPT_REGISTER`, mai comandi verso il servizio di produzione.
- I tipi dell'API sono generati in `../backend/schema/` (`api.d.ts`): si importano via `@api-schema`, non si copiano né si modificano.
  Ciò che manca all'API va in `../handoff/frontend/RICHIESTE-API.md`.
- Gli utenti Hestia della demo si generano da `hestia-registrate.json` (`simulatedHestia.ts`), mai scritti a mano:
  una forma che Hestia non manda nasconde i difetti (docs/contratto-hestia-2026-12-13.md).
- La chiave anon di Hestia entra dalla build (`VITE_HESTIA_ANON_KEY`), mai nel repo; niente altri segreti nel client.
- Performance su telefono di fascia media: obiettivi misurabili in `../handoff/frontend/README.md` §Performance.
