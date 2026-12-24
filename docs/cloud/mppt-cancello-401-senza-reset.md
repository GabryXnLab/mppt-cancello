# cloud/mppt-cancello-401-senza-reset (2026-12-24)

Base: `origin/main` (9d3e11e).

## Esito
Ipotesi **confermata** su Linux, loopback: con un corpo di 6 MiB non letto il client riceve `Broken pipe`
al posto del 401 (test nuovo senza middleware: rosso 3 giri su 3). Con hyper 1.13.1 la risposta parte,
il corpo si legge una volta sola (`poll_drain_or_close_read`) e il socket si chiude.
Che il `ConnectionReset` visto sotto wine avesse questa causa resta **non provato**: lì il corpo era `{}`.

## Cambiato
- `api/reject.rs` (nuovo): middleware che, sui rifiuti 4xx, legge e butta il corpo avanzato prima di
  rispondere; tetto 8 MiB e 2 s, oltre risponde con `Connection: close`. Con `Expect: 100-continue` e corpo
  mai letto non lo chiede. Richieste senza corpo (GET normali, SSE) passano invariate.
- `api/mod.rs`: `mod reject` e il `.layer(...)` sul router (fallback compreso).
- Vale per ogni 4xx, non solo 401/403/404/413. Nel repo nessuna rotta risponde 429 per suo conto.
- `api/reject/tests.rs`: tre test su socket loopback (401/403/404/413 con 6 MiB; corpo lentissimo; 1 GiB).

## Comportamento da sapere
- Corpo lento/enorme senza token (parte 3): anche senza middleware i due test sono verdi (hyper chiude).
  Ora un rifiuto con corpo incompleto aspetta **fino a 2 s** prima di rispondere (prima subito).
- Il corpo si butta a pezzi, senza accumularlo in memoria.

## Comandi ed esito
- `cargo check -p mpptd --all-targets`: verde.
- `backend/scripts/verifica.sh`: verde (fmt, clippy `-D warnings`, test, schema).
- `cargo test --workspace` su main: 252 verdi (36 + 214 + 0 + 2). Sul ramo: 255 (36 + 217 + 0 + 2).
- `sicurezza_senza_token_ogni_rotta_protetta_risponde_401` (invariato): 20/20.

## Non verificato
- Windows vero, wine, target `x86_64-pc-windows-gnu`; comportamento dietro nginx.
- Corpi oltre 8 MiB o più lenti di 2 s: il client può ancora ricevere un reset (voluto).
- Connessioni lente sugli **header**, numero di connessioni contemporanee, corpo lentissimo **con** token
  valido (il gestore lo aspetta senza scadenza): non toccati, fuori dal perimetro.

## Scartato
- Leggere il corpo prima dell'autenticazione: fa lavorare il server per chiunque e perde il `100-continue`.
- Scarico dentro l'estrattore `Principal`: riceve solo le intestazioni e non copre 404 e 413.
- Tetto o scadenza configurabili: nessun bisogno.
