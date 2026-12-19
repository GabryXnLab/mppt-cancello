# Dati di Hestia non riconosciuti dalla PWA e da mpptd (indagine 2026-12-13)

Regola del proprietario: un difetto si chiude con correzione, causa, altri casi e un test che lo segnali prima.

## Causa
- `store::user_json` di `hestia-auth` (`store.rs:274`) nacque con f1-06 (2026-11-03), prima dell'MFA; f16-05/06
  (2026-11-13, H78) aggiunse l'MFA senza aggiornarlo: nessun test sulle chiavi dell'oggetto utente. Hestia misura la
  parità solo per REST (`scripts/f6/check-rest-parity.sh`), non per l'auth.
- Nel cancello `handoff/frontend/CONTRATTO.md:50` dava «fattori in `GET /user`» per GoTrue senza misurarlo su Hestia;
  login e MFA reali erano «verificati contro chiamate simulate» scritte a mano (`accessData.ts`), che riproducevano le
  supposizioni (`factors`, `banned_until` ISO) e nascondevano i difetti.
- La lezione di be-86 (`backend/mpptd/tests/it/openapi_conforme.rs`, contratto verificato) non era stata estesa al lato Hestia.

## Casi (gravità) e stato (2026-12-13, sera)
| # | Campo | Effetto | Dove si corregge | Stato nel cancello |
|---|---|---|---|---|
| 1 | `factors` assente nell'utente | TOTP invisibile, niente aal2 | Hestia (richiesta 2026-12-13-cancello-factors-in-user) | aperto in Hestia (correzione in corso, non committata a d297976); il contratto lo segnala come scostamento noto |
| 2 | `banned_until` = `"infinity"` | `Date.parse` NaN: bloccato appare attivo, niente «Sblocca» | Hestia (formato date-time) + PWA robusta | PWA corretta (`fb343ba`): valore presente e illeggibile = bloccato; Hestia aperto |
| 3 | `iat` come «accesso recente» | dopo un refresh le azioni danger/critical passano senza password | mpptd + PWA: usare `amr[].timestamp` | corretto in mpptd e PWA (`330edcb`); in produzione dal 2026-12-13 (immagine `26dc5aaa…` di `75fdbf9`, modulo Iris), PWA pubblicata |
| 4 | fattori non verificati mai puliti | 422 `mfa_factor_name_conflict` alla nuova iscrizione | Hestia + PWA (nome unico, pulizia) | PWA corretta (`82e36fd`), provata dal vivo sul banco; Hestia aperto |
| 5 | 401 di Hestia non rinnova la sessione | dopo un'ora errori nelle sezioni TOTP/Accessi | PWA | corretto (`e5ead63`); il contratto ha mostrato che Hestia dà 401 **senza** `error_code` (GoTrue: 403 `bad_jwt`): si rinnova su entrambi |
| 6 | `app_metadata.role` letto dal DB invece che dal JWT | pulsante attivo ma 403 `not_admin` fino al refresh | PWA | corretto (`d8383b7`), con «Aggiorna sessione»; 403 prima e ruolo dopo il refresh provati sul banco |
| 7 | `reauthentication_needed` | consiglio «esci e rientra» sbagliato | PWA | messaggio corretto (`e8b43c9`): la policy chiede il codice di `GET /reauthenticate`, che l'app non gestisce; non provato sul banco |
| 8 | JWT HS256 di ripiego | mpptd rifiuta ogni login se manca la chiave ES256 | Hestia (allarme/rifiuto) | aperto in Hestia (il banco firma HS256: il contratto non verifica le firme) |
| 9 | utente senza `new_email`, `phone_confirmed_at`, … | nessuno oggi | Hestia (parità) | aperto in Hestia; nessun effetto sul client |

## Prevenzione
- Hestia: registrazioni da un GoTrue vero a revisione fissata + test di parità di chiavi e formati, in `verify.sh`.
- Cancello: contratto lato client contro un Hestia usa e getta (`hestia/scripts/banco-client.sh`), che chiama le
  funzioni vere di `src/core/api/hestia.ts`; simulazioni della demo generate dalle risposte vere, non a mano.

### Fatto nel cancello
- `frontend/scripts/contratto-hestia.sh` avvia il banco (`hestia/scripts/banco-client.sh`, con chiave TOTP usa e getta e
  conferma email spenta) ed esegue `contratto-hestia.mjs`: chiama le funzioni vere di `src/core/api/hestia.ts` e
  `src/core/auth/jwt.ts` su accesso, refresh, 401, iscrizione TOTP abbandonata e ripresa, verify (aal2, `amr`), ruolo
  admin dato dopo l'accesso, utenti del progetto (creazione, blocco, sblocco, elenco) e password provvisoria; controlla
  chiavi, tipi e formati. Gli scostamenti noti di Hestia (casi 1 e 2) sono in un elenco esplicito: segnalati, e quando
  spariscono la verifica fallisce, perché vanno tolti l'aggiramento e rigenerate le registrazioni.
- `--registra` scrive `src/sections/access/hestia-registrate.json`; la demo genera da lì gli utenti Hestia
  (`simulatedHestia.ts`) e `scripts/demo-conforme.test.mjs` fallisce se la demo ha chiavi, tipi o formati che Hestia
  non manda (provato a mano: `factors` e `banned_until` in date-time lo fanno fallire). Effetto: nella demo l'admin non
  mostra più il TOTP, perché Hestia oggi non manda `factors`.
- `scripts/agent/verify.sh`: `pnpm test` (Node) quando cambia `frontend/`, il contratto quando cambiano
  `frontend/src/core/api/`, `src/core/auth/jwt.ts` o gli script del contratto (minuti: compila Hestia; vuole 15 GB liberi).
- Registrazioni attuali: Hestia `d297976` (HEAD, senza le modifiche non committate di `store.rs`). Quando Hestia
  pubblica `factors` e `banned_until` RFC 3339: `frontend/scripts/contratto-hestia.sh --registra`, aggiornare `KNOWN`.

