# cloud/mppt-cancello-script-regole-caccia (2026-12-24)

Base `origin/main` (9d3e11e). Caccia a script e regole: limiti, oscillazioni, dati assenti, modifiche allo scatto.

## Corretti (ognuno con test rosso prima)
1. **Senza limite di tempo**: `sleep(n)` del pacchetto standard di Rhai è una sola operazione, `on_progress` non la
   ferma. Bloccava il motore (quindi tutte le regole) per `n` secondi; anche dal dry-run di un viewer. Ora dà errore.
2. `history()` falliva oltre 128 punti (tetto mappe 256, due voci per punto) contro i 1000 dichiarati. Tetto a 2000,
   come gli array: è un limite della sandbox **alzato**, resta finito.
3. **Dato assente**: l'attesa `for_s` contava il tempo senza letture (un campione basso, un'ora di buio, un altro:
   scattava). Ora riparte dopo oltre 120 s di giri senza lettura; un buco più breve non la azzera.
4. **Regola modificata in attesa**: l'attesa della vecchia soglia valeva per la nuova. Ora riparte.
5. `pause` con `duration_s` enorme: `now + duration_s` traboccava. Tetto 365 giorni alla validazione (una regola
   salvata con di più viene saltata, col messaggio nel log).

## Ipotesi che non reggono
- Memoria (`pad`, `blob`, raddoppi, annidamento, chiusure che si contengono) e `try/catch` sui tetti: test verdi.
- Comando che oscilla senza `reset`: guardie, 3 azioni di automazione al giorno (test) e 60 s fra commutazioni del
  carico. `reset` resta facoltativo, per scelta del modello.
- Dato assente letto come zero: soglie e condizioni sono false, `state()` è `()` (test).
- Modifica **durante** le azioni: il motore lavora sulla sua copia e rilegge solo fra un giro e l'altro (`&mut self`),
  nessun test. Spegnere o modificare vale entro un minuto, come documentato in `api/rules.rs`.

## Annotato, non corretto
- `action.*` con un comando si richiama da sola: si ferma al bilancio di 3, ma lo consuma per tutte le automazioni.
- `api/scripts.rs` `put`: legge e poi scrive; un `disable` di un altro admin nel mezzo si perde.
- Con `reset`, il tempo passato nella banda d'isteresi conta in `for_s` (documentato nel modulo).
- `replay` sullo storico non vede i buchi fra campioni: può mostrare scatti che dal vivo ora non avvengono.
- `settings()` negli script non dice l'età di `B2` (le guardie però rifiutano oltre 15 min).
- Gli script girano in fila sul runtime (fino a 200 ms l'uno); le azioni di una regola non hanno un numero massimo.

## Comandi ed esiti
- Base `origin/main`: `cargo test --workspace` 252 verdi (36 + 214 + 2), nessun rosso.
- Prima delle correzioni: `cargo test -p mpptd --lib auto::` 41 verdi, 5 rossi (punti 1-5).
- Dopo: `backend/scripts/verifica.sh` (fmt, clippy `-D warnings`, test, schema) uscita 0: 262 (36 + 224 + 2).
- Commit intermedi non provati uno per uno.

## Integrazione e non verificato
- `cloud/mppt-cancello-eco-perse` tocca `script.rs`, `act/tests.rs`, `script/tests.rs`: possibili conflitti, i test
  nuovi sono in coda ai file e usano solo il `Rig`.
- Nulla su regolatore o Elfin veri; front-end non toccato né provato.
