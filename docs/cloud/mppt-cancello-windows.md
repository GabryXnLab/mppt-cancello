# cloud/mppt-cancello-windows (2026-12-23)

Base: `origin/windows-handoff` (allineata a `origin/main`: già aggiornata). `handoff/` non toccato
(`voci.json` ha ancora `passes: false`). Stato e differenze: `docs/WINDOWS.md`.

## Cambiato
- `serve.rs`: SIGTERM solo su Unix, altrove solo Ctrl-C.
- `link/tls.rs`: mode 0600 solo su Unix. `link/tls/tests.rs`: l'asserzione sui permessi è `cfg(unix)`,
  su Linux identica.
- `store/tests.rs`: `drop(s)` prima di cancellare la cartella («Sharing violation» nel test sotto wine).
- `docs/WINDOWS.md` nuovo, una riga in `CLAUDE.md`.

## Voci
| Voce | Esito | Prova |
|---|---|---|
| WIN-01 | chiusa | `cargo check --target x86_64-pc-windows-gnu --workspace [--all-targets]`: errori in `docs/WINDOWS.md` |
| WIN-02 | chiusa («compila») | `cargo clippy --target x86_64-pc-windows-gnu --workspace --all-targets -- -D warnings`: verde; Linux invariato |
| WIN-03 | parziale: solo wine | il job `windows-latest` è vietato da questo incarico; nessun numero in `docs/tests/` |
| WIN-04 | parziale | stato scritto in `CLAUDE.md` e `docs/WINDOWS.md`; niente installazione; «provato» resta vuoto |

## Test
- Linux prima: `cargo test --workspace` 252 verdi (36 + 214 + 0 + 2); fmt e clippy puliti.
- Linux dopo: `backend/scripts/verifica.sh` verde: stessi 252, clippy, schema invariato.
- wine, primo giro (dopo WIN-02): 250 verdi, 2 rossi: `store_wal_file_and_reopen` (corretto) e
  `sicurezza_senza_token_ogni_rotta_protetta_risponde_401` (`ConnectionReset`, 10054).
- wine, dopo: `cargo test --target x86_64-pc-windows-gnu --workspace --no-fail-fast`, 8 giri, 252/252.
- wine: `mpptd.exe serve --demo`, due avvii sullo stesso archivio: `/health` `online`, `/api/v1/state` con dati.

## Non verificato
- Nulla su Windows vero; target MSVC; Ctrl-C su Windows (né sotto wine); `serve` senza `--demo`;
  PWA e script Python su Windows.
- Il `ConnectionReset` del test di sicurezza: visto 1 volta su 9 giri completi, 0 su 45 del solo test.
  Causa non individuata (ipotesi non provata: il server risponde 401 senza leggere il corpo e Windows
  chiude con reset). Su Windows vero può ripresentarsi. Test non modificato.

## Nota sull'ambiente
Qui `wine` si arrestava (`free(): invalid pointer`) con l'ambiente della VM; funziona con
`env -i … /usr/lib/wine/wine64`, usato come runner da un file nello scratchpad, non committato.

## Scartato
- `ctrl_close`/`ctrl_shutdown` di Windows: codice non provabile qui.
- ACL esplicita sulla chiave TLS: nuova dipendenza o `unsafe`; documentato il limite.
- Cambiare il percorso predefinito `/data` su Windows: basta `--db`.
- Workflow `windows-latest`: vietato dall'incarico.
