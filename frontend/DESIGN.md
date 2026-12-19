# DESIGN.md — Linguaggio visivo «Monolite Fotovoltaico»

Questo documento definisce il linguaggio visivo e di movimento condiviso da tutte le sezioni di **Cancello Solare · MPPT**.
È un **linguaggio comune, non un kit di componenti**: tutte le sezioni appartengono allo stesso strumento di precisione,
ma nessuna ricicla le forme o i layout di un'altra.

Mockup di riferimento (in `brain/...`):
- `mockups_concept_a_helios_*.jpg` — arco solare e flusso particellare verticale
- `concept_b_orbital_*.jpg` — anelli orbitali, fasi e righello margine di stacco
- `concept_c_monolith_*.jpg` — griglia tecnica hairline 1px, croci di registro, zero card generiche

---

## 1. Identità e atmosfera

- **Nero OLED puro** (`#050506`) come tela di fondo: su telefono la UI si fonde con la cornice.
- **Struttura rigorosamente monocromatica**: nero, grigi calibrati, bianco ad alto contrasto (`#F6F7FA`).
- **Il colore è un segnale fisico, mai decorazione**: i colori cromatici compaiono solo per rappresentare energia solare,
  flussi di carica, stati operativi e classi di rischio.
- **Hairline 1px e tacche di calibrazione** al posto di card arrotondate tutte uguali e ombreggiature pesanti.
- **Mobile-first** (390 px come riferimento primario; desktop 1440 px come estensione ariosa a colonne asimmetriche).

---

## 2. Palette e token CSS (`src/styles/tokens.css`)

### Superfici e inchiostri (mono)
- `--bg-void: #050506` — fondo OLED primario
- `--bg-panel: #0B0C0F` — piani incassati e fasce tecniche
- `--bg-elevated: #12141A` — fogli, modali e superfici attive
- `--bg-hover: #191C24` — stato interattivo
- `--line-hair: rgba(255, 255, 255, 0.09)` — griglia e separatori silenziosi
- `--line-strong: rgba(255, 255, 255, 0.20)` — bordi strutturali e mirini
- `--ink-primary: #F6F7FA` — cifre principali, titoli, stato nominale
- `--ink-secondary: #9BA1AE` — etichette, descrizioni, unità secondarie
- `--ink-muted: #606675` — micro-etichette, tacche, metadati

### Colori semantici (solo energia, stati, rischi)
- `--energy-solar: #FFB800` — luce fotovoltaica, fase `bulk`, potenza in ingresso
- `--energy-absorb: #38BDF8` — fase `absorb`, regolazione in tensione costante
- `--energy-float: #34D399` — fase `float`, collegamento `online`, esito `applied`, carica sana
- `--energy-night: #818CF8` — fase `night`, riposo notturno
- `--risk-caution: #F59E0B` — classe `caution`, dato `stale`, esito `unverified`, avvisi medi
- `--risk-danger: #FB7185` — classe `danger`, blocco carica, allarmi alti
- `--risk-critical: #EF4444` — classe `critical`, stacco batteria, interblocco `LOAD`, errore/rifiuto

---

## 3. Tipografia e ritmo

- **Display & UI**: `'Space Grotesk', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif`
- **Numeri, unità, timestamp, hex**: `'JetBrains Mono', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace`
- **Regola obbligatoria**: ogni valore numerico che cambia (volt, ampere, watt, Wh, età, timer, hex) usa
  `font-variant-numeric: tabular-nums` (classe `.tnum`) così le cifre non vibrano mai durante gli aggiornamenti live.
- **Scala tipografica**:
  - Monumento telemetrico: `clamp(2.25rem, 9vw, 3.5rem)`, peso `600`, tracking `-0.03em`
  - Titolo sezione: `clamp(1.25rem, 3.6vw, 1.6rem)`, peso `600`, tracking `-0.02em`
  - Etichetta tecnica: `0.6875rem` (11 px), maiuscolo, tracking `+0.10em`, `--ink-muted`
- **Spaziatura**: passo 4 px (`4, 8, 12, 16, 24, 32`), padding orizzontale mobile `16px`, target touch minimi `44x44px`.

---

## 4. Principi di movimento e performance (60 fps su CPU ×4)

1. **Interpolazione continua**: lo stream SSE invia campioni ogni 2–3 s in `live=1` e ogni 30 s a riposo. Le viste
   animate interpolano con `requestAnimationFrame` (`lerp` esponenziale) fra un campione e il successivo: il flusso
   solare non scatta mai.
2. **Solo proprietà del compositore o Canvas 2D**:
   - In CSS animare **esclusivamente** `transform` e `opacity`.
   - Vietato animare `width`, `height`, `top`, `left`, `margin`, `padding`, `box-shadow` o `filter: blur()` a ogni frame.
   - Per particelle, oscilloscopi, archi e flussi complessi usare **Canvas 2D** con `dpr = Math.min(window.devicePixelRatio || 1, 2)`.
3. **Risparmio batteria e CPU**:
   - Fermare ogni loop `requestAnimationFrame` quando `document.hidden === true` (`visibilitychange`).
   - Fermare i canvas fuori schermo con `IntersectionObserver`.
   - Rispettare sempre `@media (prefers-reduced-motion: reduce)` e il toggle locale `reduceAnimations`.
4. **Budget JS**: entry iniziale + vendor < 150 KB gzip; ogni sezione caricata in lazy chunk separato.

---

## 5. Sicurezza visibile in tutta l'app

- **Età del dato e `stale`**: se `stale === true`, `link.status !== 'online'`, età > 120 s o lettura da cache offline,
  i numeri non devono mai sembrare freschi (indicatore ambra/rosso + opacità attenuata + etichetta esplicita dell'età).
- **Piano prima di agire**: nessuna azione muta il regolatore senza passare da `core/plan` (`piano → conferma → esito`).
- **Esito vero**: mai mostrare «Fatto» se `state !== 'applied'`. Distinguere `applied`, `unverified`, `rejected`, `failed`.
- **Interblocco `link_power=load`**: router 4G ed Elfin vivono sull'uscita `LOAD`. Lo spegnimento remoto dell'uscita DC è
  **impossibile per scelta** del backend: va spiegato con chiarezza, mai nascosto.
- **Stime dichiarate**: il server non fornisce un SoC % affidabile; qualsiasi stima derivata va dichiarata «Stima».

---

## 6. Manifesto Anti-Ripetizione («Un linguaggio, zero cloni»)

Ogni sezione deve avere una **forma propria**, studiata per ciò che mostra. È vietato copiare layout o pattern di altre
sezioni (niente muro uniforme di card o tabelle identiche):

| Sezione | Cartella | Forma visiva distintiva |
|---|---|---|
| **Adesso** | `sections/now` | Scena Canvas 2D fotonica (PV → MPPT → Batteria → LOAD) + telemetria monumentale + fascia margine stacco |
| **Storico ed energia** | `sections/history` | Oscilloscopio Canvas 2D multi-traccia con scrub touch, buchi espliciti tratteggiati, nastro giornata solare e matrice salute batteria |
| **Controllo (Impostazioni + Comandi)** | `sections/control` | Righello verticale calibrato delle soglie di tensione + interruttori a sicura meccanica (con blocco fisico `load_off`) + diff cronologico tastierino |
| **Regole** | `sections/rules` | Grafo verticale a nodi (`Trigger → Condizioni → Azioni`) espandibile + simulatore inline dry-run e timeline replay |
| **Macro e Script** | `sections/flows` | Binario sequenziale con nodi `wait`/`expect` per le Macro; laboratorio editor monospace con validazione inline e console dry-run per Rhai |
| **Profili** | `sections/profiles` | Matrice comparativa a vettori di delta (`attuale → profilo`) con pietra miliare `baseline` |
| **Avvisi e Notifiche** | `sections/alerts` | Feed radar incidenti con barra laterale di severità e conteggio soppressi + plancia ping canali ntfy/Telegram |
| **Registro Azioni** | `sections/actions-log` | Ledger cronologico denso a riga singola espandibile in-place con decodifica esadecimale TX/RX |
| **Collegamento e Diagnostica** | `sections/link-diag` | Monitor RF/SIM con budget traffico + flusso live frame RS485 + console RAW a 8 byte esadecimali con checksum live |
| **Accessi** | `sections/access` | Registro identità membri con matrice ruoli inline + cassaforte token con rivelazione one-shot |
| **Sito** | `sections/site` | Schema topologico interattivo del cablaggio reale (`PV → MPPT → Batteria + LOAD → Router/Elfin`) con parametri di guardia |
| **Identità e App** | `sections/auth` | Portale d'accesso monolitico + flusso iscrizione TOTP/QR + centro preferenze PWA/offline |
