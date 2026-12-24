# cloud/mppt-cancello-caccia-avversaria (2026-12-24)

Base `origin/main` (9d3e11e). Caccia su backend e logica: comandi ripetuti o fuori ordine, riconnessione, autorizzazione.
Non toccati i file di `cloud/mppt-cancello-windows` (`serve.rs`, `tls*`, `store/tests.rs`, `CLAUDE.md`).

## Corretti (ognuno con test rosso prima)
1. Client staccato durante `apply`: axum lasciava cadere l'handler col comando già sul bus, senza riga in `actions`
   né ritorno a tempo. Ora l'esecuzione sta in un compito suo.
2. Due `apply` di piani diversi insieme superavano bilanci e intervallo del carico (le guardie leggevano il registro
   prima della riga del primo). Ora un `apply` alla volta.
3. Macro: il ritorno a tempo si armava a fine macro (durata spostata delle attese, fino a 10 min; perso al riavvio).
   Ora si arma al passo.
4. Due azioni a tempo uguali: il ritorno della più vecchia annullava la più nuova. Ora la nuova la sostituisce.
5. Collegamento chiuso: cache non `stale` per 90 s e vecchio poller (con le vecchie `B2`) vivo fino a 30 s,
   anche dopo la riconnessione.
6. Un'azione `pause` di una regola accorciava la pausa senza scadenza di un admin, riaprendo le automazioni.
7. Front-end: la risposta di un piano chiuso finiva nel foglio aperto dopo (piano o esito dell'altro).

## Comandi ed esiti
- Prima: `cargo test --workspace`: 252 verdi (36 + 214 + 2), nessun rosso. `pnpm test`: 10 verdi.
- Dopo: `backend/scripts/verifica.sh` (fmt, clippy `-D warnings`, test, schema): verde, 258 (36 + 220 + 2);
  `mpptd --lib` altri 3 giri 220/220. `pnpm test` 12/12, `pnpm typecheck` e `pnpm build` verdi.
- Rossi prima della correzione: i 6 test Rust nuovi (difetti 1-6) e i 2 di `scripts/plan-engine.test.mjs`.
- Commit backend uno per uno: clippy `-D warnings` e test verdi (253, 254, 255, 256, 258); fmt solo sull'HEAD.

## Non fatto (supera il brief o serve una decisione)
- **Il più serio**: se l'eco di `load_off`/`block_charge` si perde (timeout o collegamento chiuso dopo l'invio), il
  regolatore può aver eseguito ma nessun ritorno viene armato: il carico può restare spento. Il test
  `timed_only_applied_or_unverified_steps_are_armed` fissa questo comportamento: correggerlo vuol dire cambiare il
  test, quindi non fatto. Proposta: armare anche sugli esiti sconosciuti (il ritorno è idempotente).
- Riavvio del servizio fra invio del comando e armo del ritorno: ritorno perso (servirebbe armare prima di inviare).
- Il turno unico vale solo per gli `apply` dell'API: automazioni e macro in corso non lo prendono, e una macro
  avviata da regola non usa `begin_macro`.
- Dopo il riavvio gli id SSE ripartono: un client con `Last-Event-ID` più basso del nuovo ultimo non riceve `resync`.
- `POST /automation/pause` con durata (operator) sovrascrive la pausa senza scadenza; `resume` da operator è voluto
  (c'è il test), quindi lasciato.

## Effetti da sapere
- Un'azione a tempo sostituita risulta `returned` in `/timed`, col motivo in `detail` (nessun stato nuovo nell'API).
- Un `apply` aspetta che finisca quello in corso (di norma pochi secondi); il piano può scadere in coda.

## Non verificato
- Nulla su regolatore o Elfin veri; il distacco del client è provato lasciando cadere il futuro, non con HTTP vero.
- Foglio del piano in un browser; `handoff/` e `ARCHITETTURA.md` non sono nel repo: scelte fatte sui commenti del codice.

## Scartato
- Sospendere i comandi fra riconnessione e controllo d'identità: con il difetto 5 corretto il nuovo poller non ha
  `B2` finché non la rilegge, e la finestra resta minima (non provata).
- Controllo di ruolo, JWT, token e permessi di regole, script e macro: letti, niente da correggere oltre il punto 6.
