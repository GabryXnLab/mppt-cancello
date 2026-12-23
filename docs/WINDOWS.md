# Windows

`mpptd` e `ampinvt` come processo utente su Windows. Stato al **2026-12-23**:

| Cosa | Stato |
|---|---|
| `ampinvt`, `mpptd` per `x86_64-pc-windows-gnu` | **compila** (clippy `-D warnings`, test compresi) |
| Test del workspace | eseguiti sotto **wine 9.0**, non su Windows |
| `mpptd serve --demo` | avviato sotto **wine 9.0**, non su Windows |
| Windows vero | **non provato** |
| Target `x86_64-pc-windows-msvc` | **non provato** |
| PWA (`frontend/`), script Python in `src/` | **non provati** su Windows |

## Primo controllo (WIN-01)
`cargo check --target x86_64-pc-windows-gnu --workspace --all-targets`, prima delle modifiche:

- `ampinvt`: nessun errore.
- `mpptd`, `src/serve.rs:27`: `tokio::signal::unix` (SIGTERM) non esiste.
- `mpptd`, `src/link/tls.rs:55` e `:60`: `OpenOptionsExt::mode` non esiste.
- `mpptd`, `src/link/tls/tests.rs:77` e `:81`: `PermissionsExt::mode` non esiste.

## Differenze rispetto a Linux
- **Arresto**: solo Ctrl-C. Chiudendo la finestra o terminando il processo non c'è lo spegnimento ordinato.
- **Chiave TLS** (`elfin-tls-key.der`): niente mode 0600, eredita i permessi (ACL) della cartella
  dell'archivio. Tenere l'archivio in una cartella del proprio profilo.
- **Percorsi**: il predefinito `/data/…` su Windows punta a `\data\` dell'unità corrente.
  Passare sempre `--db` (o `MPPTD_DB`; con `--demo` solo `--db`).
- `backend/scripts/*.sh` richiedono bash; lo scenario Linux resta quello di riferimento.

## Incroci da Linux
Servono `mingw-w64` e `rustup target add x86_64-pc-windows-gnu`; dalla cartella `backend/`:

```bash
cargo clippy --target x86_64-pc-windows-gnu --workspace --all-targets -- -D warnings
CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER=wine cargo test --target x86_64-pc-windows-gnu --workspace
```

## Installazione e aggiornamento
Non ci sono: nessun installatore e nessun servizio Windows. La distribuzione resta l'immagine Linux.
