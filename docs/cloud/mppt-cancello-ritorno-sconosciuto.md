# cloud/mppt-cancello-ritorno-sconosciuto (2026-12-24)

Base `origin/main` (9d3e11e). Caccia al parser (`ampinvt`: `frame`, `decode`, `registry`, `sim`). Solo `backend/ampinvt`.

## Difetti corretti (provati leggendo il codice, **non** con un test visto rosso)
1. `decode.rs`, `Time::from_digits`: `d[0] * 10 + d[1]` in `u8`. Frame `B1`/`B2` con checksum giusto ma byte di
   fascia oltre 9: panico in debug, orario falso in release (26 decine → 4). Ora il campo vale `u8::MAX`:
   il resto del frame resta leggibile e l'orario non si può riscrivere (`OutOfProtocol`).
2. `sim.rs`, `write_param`: una `D0` grezza di fascia con byte non decimali poteva essere accettata e salvata
   (p.es. `00 00 1A 00`, poi panico al punto 1). Ora `EE 03`.
3. `sim.rs`, `advance`: `D0 21` sotto 1100 (il limite del codec è 0) mandava in panico `clamp(1100, carica)`.

## Comandi eseguiti
- `cargo fmt -p ampinvt`, `cargo check -p ampinvt --all-targets`: puliti a ogni passo.
- Modello Python del lettore (fuori dal repo) sulle asserzioni dei test di `frame`: passano. Non sostituisce `cargo test`.

## Test prima e dopo
- **Nessun test Rust eseguito, né prima né dopo** (richiesta di stanotte: al massimo `cargo check -p`).
  La base di main non è misurata (il ramo della caccia precedente riporta 252 verdi sulla stessa base).
- Aggiunti 12 test: 4 `frame`, 3 `decode`, 2 `registry`, 3 `sim`.

## Da fare prima di integrare
- `backend/scripts/verifica.sh` (fmt, clippy `-D warnings`, test del workspace, `mpptd` compreso).

## Lettore: esito
Frame spezzati in ogni punto, troncati, con un byte corrotto o preceduti da rumore: nessun panico né lettura falsa
nei casi provati dal modello. Niente da correggere.

## Limiti noti, non corretti
- Un falso inizio `01 B1` nel rumore trattiene una risposta più corta finché non arrivano altri byte: il bus
  pulisce il lettore a ogni richiesta, quindi costa un timeout (fissato da un test). Emettere prima un frame interno
  rischierebbe letture false.
- Il checksum è di 8 bit: un allineamento sbagliato o due errori che si compensano passano 1 volta su 256 circa.
- Il ramo `MAX_BUFFER` di `FrameReader::push` non è raggiungibile (dopo il ciclo restano meno di 93 byte): lasciato.
- Fasce con cifre valide ma orario impossibile (29:00) passano come le dice il frame.

## Scartato
- Un nuovo `DecodeError` per le fasce illeggibili: avrebbe buttato tutte le impostazioni per un solo campo.
- Allocazioni nel percorso di lettura: un `Vec` per frame (lo richiede `Response`) e uno per gli eventi, a
  pochi frame al secondo; nulla da guadagnare.
