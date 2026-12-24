# mppt-cancello-connessioni-lente (2026-12-24)

Base: `origin/main` (9d3e11e). Ramo locale: `notte/mppt-cancello-connessioni-lente`.
**NON COMPILATO E NON PROVATO.** Push non fatto (l'hook della notte lo blocca); destinazione prevista:
`cloud/mppt-cancello-connessioni-lente`.

## Esito
I tre punti ci sono su `origin/main` e nessun ramo non integrato li corregge (cercato nei rami che toccano
`serve.rs` o `api/`). Confermati leggendo il sorgente di axum 0.8.9 e hyper 1.13.1, non ancora eseguendo:
- intestazioni lente: `axum::serve` non imposta il timer di hyper, quindi i suoi 30 s di default non valgono;
- connessioni: nessun tetto;
- corpo lento con token valido: l'estrattore `Bytes` aspetta senza scadenza.

## Cambiato
- `mpptd/src/server.rs` (nuovo): server HTTP/1 su hyper. Intestazioni entro 30 s, corpo entro 30 s **totali**,
  256 connessioni (oltre aspettano nella coda del sistema, senza `accept`). Vale con e senza token.
- `serve.rs` lo usa al posto di `axum::serve`; spegnimento ordinato come prima.
- `Cargo.toml`/`Cargo.lock`: `hyper` e `hyper-util` dirette, stesse versioni già nel lock (lock scritto a mano).
- `server/tests.rs`: tre test dei difetti (intestazioni, tetto, corpo a contagocce) e tre di guardia
  (richieste normali e gestore lento, SSE oltre le scadenze, spegnimento).

## Comportamento da sapere
- Corpo scaduto: il client riceve 400 (rifiuto di axum) e la connessione si chiude; il gestore non parte.
- Una connessione tenuta aperta e ferma ora si chiude dopo 30 s. Il vhost nginx non usa keepalive verso il
  servizio, quindi non dovrebbe cambiare nulla.
- Ogni flusso SSE occupa un posto dei 256 finché è aperto.

## Da lanciare
Da `backend/`:
1. `cargo check -p mpptd --all-targets`
2. Rosso atteso su `a7cd7fc` (ancora `axum::serve`): `cargo test -p mpptd --lib server::` → 3 rossi
   (`intestazioni_…`, `oltre_il_tetto_…`, `corpo_a_contagocce_…`) e 3 verdi.
3. In testa al ramo: lo stesso comando → 6 verdi; poi `scripts/verifica.sh` e `scripts/prova.sh demo`.

`tachys controlla --base origin/main`: verde (0 errori, 3 avvisi preesistenti).

## Dubbi
- 30 s / 30 s / 256 sono scelte mie, non misurate; non configurabili.
- Dietro nginx, coi default, intestazioni e corpo lenti dall'esterno si fermano già a nginx: la correzione
  protegge soprattutto l'accesso diretto alla porta. Non provato.
- Come prima con `axum::serve`, lo spegnimento aspetta anche i flussi SSE ancora aperti (non toccato).

## Cosa resta
- Client che **legge** lentissimo la risposta: nessuna scadenza in scrittura (fuori dalle tre voci).
- Unione: il ramo `401-senza-reset` non tocca questi file; il suo scarico (2 s) sta dentro la scadenza del corpo.
  `eco-perse` e `windows` toccano altri punti di `serve.rs`: possibili conflitti banali.
