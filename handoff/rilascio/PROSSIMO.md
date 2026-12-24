STATO: decisione

Decide il proprietario, perché il push su `main` aggiorna da solo il servizio che comanda il cancello:
- `integrazione/2026-12-24`: il lotto (contenuto e limiti in `STATUS.md`).
- `fix/ritorno-a-tempo`: il lotto più la correzione del ritorno a tempo quando si perde la risposta.

**Pubblicare**: `git push origin <ramo>:main` (avanzamento semplice da 9d3e11e); la CI rifà le prove e pubblica le immagini, il timer `mppt-cancello-autodeploy` le applica entro circa 5 minuti.
**Versione viva prima**: backend `ghcr.io/gabryxnlab/mppt-cancello@sha256:244be7bfb936bbf389ad97db154f8077229648856d9c44380046306b6fabd7e5` (commit b3fd70e), PWA (dal 20/12, icone nuove) `mppt-cancello-frontend@sha256:7c4ae926bb926ac1d3253cf934da7ea3500223105796ecb39f0f51efa5e30bc3`.
**Tornare indietro**: `git revert` dei commit su `main` e push: il timer applica la versione ricostruita. Riapplicare a mano il digest vecchio non basta: finché il timer è attivo rimette `latest`. Non ci sono migrazioni dell'archivio. La procedura non è stata provata.
Prima di tornare indietro controllare che non ci siano azioni a tempo in corso: la versione vecchia ignora le righe `sending`.

**Dopo il rilascio, di persona**: `load_off` a tempo con ritorno, poi lo stesso con un riavvio del servizio a metà. `C0 03/04` non sono mai stati provati sul regolatore vero e richiedono l'uscita in modalità remota (4). Serve il collegamento con l'Elfin attivo: il 2026-12-24 era assente da circa tre giorni (`curl -s http://127.0.0.1:8042/health`).
