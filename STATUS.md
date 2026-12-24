# STATUS — mppt-cancello

Aggiornato nell'integrazione generale del 2026-12-24. Il rilascio è automatico: ciò che arriva su `main` diventa immagine GHCR
(`.github/workflows/build.yml`) e il timer `mppt-cancello-autodeploy.sh` aggiorna backend (Iris) e PWA da soli.
Nessuna prova di questo lotto è stata fatta su regolatore o Elfin veri.

## Entrato in questo lotto (da rami `cloud/*` e `notte/*`)
Prova del lotto: `cd backend && scripts/verifica.sh` (fmt, clippy `-D warnings`, test, deriva dello schema); front-end: `pnpm test`, `pnpm typecheck`, `pnpm build`.
- **Comandi e ritorni a tempo** (`mpptd`: `control/`, `store/timed.rs`, `events.rs`):
  - il ritorno a tempo si scrive (`sending`) prima di inviare il comando e si arma (`armed`) con l'eco; all'avvio le `sending` diventano `armed`;
  - turno unico sul regolatore (`control/gate.rs`) per API, regole, script e macro; una macro alla volta per id; nelle macro il turno si prende a ogni passo con ricontrollo di bilanci e intervallo del carico;
  - un `apply` alla volta, portato a termine anche se il client si stacca; una azione a tempo nuova sostituisce il ritorno della precedente; il ritorno delle macro si arma al passo;
  - collegamento chiuso: cache subito `stale`, il vecchio poller termina; la pausa di una regola non accorcia una pausa più lunga;
  - id SSE dall'ora di avvio (ms): dopo un riavvio un client con `Last-Event-ID` più basso riceve `resync`;
  - front-end: la risposta di un piano chiuso non tocca il foglio aperto dopo (`core/plan/engine.ts`).
- **Regole e script** (`auto/`): `sleep` non esiste più negli script; `history()` regge i punti dichiarati; l'attesa `for_s` riparte dopo un buco di letture oltre 120 s o se il trigger cambia; `pause` con `duration_s` al massimo 365 giorni (una regola salvata con di più viene saltata, messaggio nel log).
- **Protocollo** (`ampinvt`): byte di fascia non decimali non danno più panico né orario falso (campo `u8::MAX`, orario non riscrivibile); il simulatore non va in panico su `D0` estreme; test del lettore a flusso con frame spezzati/corrotti.
- **HTTP** (`mpptd`): `api/reject.rs`, i rifiuti 4xx scaricano il corpo (tetto 8 MiB e 2 s) prima di rispondere, così il client riceve lo stato e non un reset; `server.rs` sostituisce `axum::serve` con scadenze (intestazioni 30 s, corpo 30 s totali, risposta non ritirata 30 s) e tetto di 256 connessioni (non configurabili, non misurati; ogni flusso SSE occupa un posto; lo spegnimento aspetta ancora gli SSE aperti). Un corpo scaduto dà 400 e chiude. Dipendenze dirette `hyper` e `hyper-util` (versioni già nel lock, lock scritto a mano dal ramo notturno).
- **Windows**: `mpptd` compila per `x86_64-pc-windows-gnu` (SIGTERM e permessi 0600 solo su Unix); stato in `docs/WINDOWS.md`.
- **Build**: `backend/tachys.toml` e `verifica.sh` usano `tachys prova` in locale (la CI usa cargo).

## Rimasto a metà / noto, non corretto
- **Risposta persa dopo l'invio (corretto SOLO nel ramo `fix/ritorno-a-tempo`, non nel lotto)**: se la risposta a `load_off`/`block_charge` si perde (silenzio, collegamento caduto) il ritorno a tempo resta armato alla durata chiesta; si scarta solo su rifiuto `EE` o invio mai partito. L'esito mostrato resta `failed`, ma il conto alla rovescia compare fra le azioni a tempo. Un ritorno rifiutato o senza risposta si rilegge: se lo stato è già quello sicuro è chiuso, altrimenti si ritenta ogni 60 s (gli avvisi si fermano a `max_repeats`). Il rifiuto tardivo di un altro `C0` non viene più preso per quello del comando in corso (`link/bus.rs`).
  Limite noto: con l'uscita spenta per scelta (modalità 0 o crepuscolare) un `load_off` con risposta persa ritenta ogni 60 s finché il carico non è acceso: circa 1.440 righe al giorno nel registro, e se nel frattempo si passa alla modalità remota (4) il carico si accende entro un minuto. Miglioria possibile: diradare i tentativi.
  **Da sapere per il proprietario**: due test fissavano il comportamento vecchio e sono cambiati di proposito: `timed_only_applied_or_unverified_steps_are_armed` (sostituito da `timed_a_reply_lost_after_the_send_keeps_the_return` e altri due) e `timed_a_command_not_executed_leaves_no_row` (ora prova un rifiuto e un invio mai partito, non il silenzio, dal quale non si può sapere se il comando è stato eseguito).
  Resta: senza eco il ritorno di un comando precedente non viene sostituito, quindi il carico può riaccendersi prima della nuova durata.
- Una macro non riserva in anticipo le scritture dei passi futuri (può fermarsi a metà); pausa e bilancio delle automazioni si controllano solo all'avvio della macro.
- `POST /automation/pause` con durata (operator) sovrascrive la pausa senza scadenza; `resume` da operator è voluto.
- Un'azione a tempo sostituita risulta `returned` in `/timed` col motivo in `detail`; per pochi secondi `/timed` mostra `armed` un comando ancora in volo.
- Regole/script: `action.*` con comando si richiama da sola (si ferma al bilancio di 3, ma lo consuma per tutte); `api/scripts.rs` `put` legge e scrive (un `disable` concorrente si perde); `replay` non vede i buchi fra campioni; `settings()` negli script non dà l'età di `B2`; script in fila (fino a 200 ms l'uno), nessun massimo di azioni per regola.
- Parser: un falso inizio `01 B1` nel rumore costa un timeout; checksum a 8 bit (1 errore su 256 può passare); fasce con orario impossibile (29:00) passano come le dice il frame.
- HTTP: uno stream SSE aperto (serve un token) e mai letto tiene il posto finché i buffer non si riempiono, ben oltre 30 s.
- HTTP: SIGTERM con uno stream SSE aperto aspetta finché Podman non uccide il processo (10 s): **già così nella versione viva** (`axum::serve`), i ritorni a tempo sono nell'archivio e ripartono; corpo lentissimo con token valido ora scade a 30 s, non misurato dietro nginx; un rifiuto con corpo incompleto attende fino a 2 s.
- Windows: WIN-03 (test su Windows vero) e WIN-04 aperte; `handoff/windows/` dice dove riprendere. Il `ConnectionReset` visto sotto wine su `sicurezza_senza_token_…` (1 giro su 9) ha una causa plausibile (hyper chiude con corpo non letto, ipotesi confermata su Linux con 6 MiB) corretta da `api/reject.rs`, ma su Windows vero non è provata.

## Da fare dal proprietario
- Nessun firmware da toccare. Dopo il rilascio automatico, prova fisica a mano (mai fatta dagli agenti): un `load_off`/`load_on` a tempo dall'app con ritorno atteso, una macro, e un riavvio del servizio a metà di un'azione a tempo (il ritorno deve ripartire).
- Decidere se pubblicare `integrazione/2026-12-24` da solo o `fix/ritorno-a-tempo` (che lo contiene).
- Provare su Windows vero (PC `bonini-net`) con `~/.claude/skills/ottimizza-claude/kit/prova-windows.sh <worktree> -- --manifest-path backend/Cargo.toml`: ora anche `mpptd`.
- `scripts/prova.sh demo` richiede `ss` (iproute2): non girato nei test del ramo eco-perse.

## Rami superati
Nessun ramo `cloud/*` o `notte/*` di mppt-cancello resta aperto dopo il lotto: `cloud/mppt-cancello-caccia-avversaria` è contenuto in `cloud/mppt-cancello-eco-perse`; `windows-handoff` e `cloud/mppt-cancello-windows` condividono il commit 156e1f5. Resoconti originali recuperabili da git (`docs/cloud/<voce>.md` sui rami remoti).
