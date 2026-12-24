# cloud/mppt-cancello-eco-perse (2026-12-24)

**Ordine di integrazione**: il ramo parte da `origin/main` (9d3e11e) ma contiene, con un avanzamento veloce,
`origin/cloud/mppt-cancello-caccia-avversaria` (5001e9b, non integrato): il turno unico (punto 2) nasce lì e i punti
partono dal suo «Non fatto». Integrare quello prima, o questo al posto di entrambi.

## Verifica dei punti su origin/main
1. Riavvio fra invio e armo: presente (`execute`, poi `arm`). Corretto.
2. Turno unico: su `main` non esisteva affatto; su caccia valeva solo per gli `apply` dell'API. Corretto.
3. SSE: il caso della voce (`Last-Event-ID` **più alto** del nuovo ultimo) dava già `resync`
   (`id_di_un_altra_vita_e_perdita`). Il difetto vero, scritto nel resoconto di caccia, è il **più basso**. Corretto.

## Cambiato
1. La riga del ritorno nasce `sending` prima dell'invio; `armed` con l'eco, cancellata se il comando non è passato.
   All'avvio le `sending` diventano `armed`. Se la riga non si può salvare il comando non parte.
2. `control/gate.rs`: turno e «macro in corso» comuni. Regole: guardie ed esecuzione nel turno. Script: ricontrollo
   nel turno. Macro: turno a ogni passo (non per tutta la durata, attese fino a 10 min) e ricontrollo di scritture
   del giorno e intervallo del carico. Le macro da regola usano `begin_macro`.
3. Gli id SSE partono dall'ora di avvio in ms. Front-end invariato: su `resync` rilegge già `/state`.

## Comandi ed esiti
- Base `origin/main`: `cargo test --workspace` 252 verdi (36 + 214 + 2), nessun rosso. Caccia: 258 (suo resoconto).
- Dopo: `backend/scripts/verifica.sh` (fmt, clippy `-D warnings`, test, schema) verde: 266 (36 + 228 + 2).
- Rossi senza correzione: punto 1 copiando il test su 5001e9b; punti 2 e 3 togliendo turno, ricontrollo,
  `begin_macro` e base degli id (6 rossi: `rules_command_waits…`, `rules_macro_already_running…`,
  `script_apply_waits…`, `a_macro_step_waits…`, `a_macro_rechecks…`, `id_piu_basso…`).
- `scripts/prova.sh`: verdi base, letture, storico, stream, azioni, regole, profili, macro, ctl, migrazione.
  `demo` rosso per l'ambiente (`ss` non installato), fermo al quarto passo: il resto dello scenario non è girato.
- Commit intermedi: solo `cargo check -p mpptd --tests`; test e clippy sull'HEAD.

## Effetti da sapere
- `GET /timed` può mostrare per pochi secondi come `armed` un comando ancora in volo (`/state` no).
- Un passo di macro rifiutato al ricontrollo è `failed`, col motivo; i successivi `skipped`.
- Le regole ora aspettano l'`apply` in corso.
- `serve.rs` è toccato anche da `cloud/mppt-cancello-windows`: possibile conflitto (due punti piccoli).

## Non verificato
- Nulla su regolatore o Elfin veri; il riavvio è simulato annullando il compito, non uccidendo il processo.
- Il front-end con id a 13 cifre: letto il codice (`Number`), non provato in un browser.

## Non fatto
- Eco persa senza riavvio (timeout o collegamento chiuso): nessun ritorno, come prima; il test
  `timed_only_applied_or_unverified_steps_are_armed` lo fissa e non è stato toccato. (Dopo un riavvio a metà
  invio il ritorno invece si fa: il comando opposto è idempotente.)
- Una macro non riserva in anticipo le scritture dei passi futuri: se altri le consumano, si ferma a metà.
- Pausa e bilancio delle automazioni si controllano solo all'avvio della macro.

## Scartato
- Turno tenuto per tutta la macro: bloccherebbe `apply` e regole per minuti.
- Epoca separata nell'id SSE (`vita-numero`): cambierebbe il formato e il client.
