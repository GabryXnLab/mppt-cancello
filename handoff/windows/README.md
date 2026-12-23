# handoff/windows: mppt-cancello anche su Windows

Origine: requisito del proprietario del 2026-12-23: tutti i progetti, Iris e Riftgate compresi, funzionano anche su Windows. Censimento completo e vie di prova: `~/.cache/sorveglianza/windows.md`.

## Cosa vuol dire qui
Telemetria MPPT: `mpptd` può girare su un PC (comandi.md:7 usa già findstr/arp per Windows); la PWA è indipendente. SIGTERM unix in backend/mpptd/src/serve.rs:27, mode 0600 in link/tls.rs:55-60.


## Regole di prova (onestà)
Come si prova (nessun acquisto): (a) `cargo check --target x86_64-pc-windows-gnu` da ohos o da CI, mai su nexus-core: dichiara «compila»; (b) job `windows-latest` lanciato a mano con `gh workflow run` (minuti Windows ×2, repo privato = quota 2.000/mese: un solo giro per prova, si legge `gh api orgs/GabryXnLab/settings/billing/usage` prima); (c) VM Windows con KVM su ohos solo se il proprietario la prepara. «Funziona» solo con test o esecuzione girati su Windows con l'esito in docs/; il resto è «compila» o «non provato». **Via principale dal 2026-12-23 (decisione del proprietario, supera (b) e (c)): il PC Windows `bonini-net`**, solo con `~/.claude/skills/ottimizza-claude/kit/prova-windows.sh <worktree> [-- -p <crate>]` lanciato da nexus-core: compila su ohos, esegue sul PC, riporta gli esiti, pulisce, una prova alla volta. Prima si leggono i test che elenca e si scrivono in `scripts/agent/prova-windows.skip` quelli che aprono porte non loopback, escono in rete o toccano servizi e registro (firewall del PC spento). Mai `ssh pcwin` a mano per installare, compilare o cambiare rete, firewall, servizi, tunnel. Uscita 75 = PC o ohos assenti: si annota e si passa ad altro. A lotti, non a ogni voce. Il job GitHub non serve più per «funziona». `prt-bonini-a` resta vietato. Censimento e vie di prova: ~/.cache/sorveglianza/windows.md.

- Il nucleo che compila e i test vengono prima; installazione, servizio e aggiornamento dopo.
- Niente build su nexus-core: compilare su ohos (`ssh ohos`, `nix develop` di build-kit) o in CI. Linux invariato: stessi test verdi prima e dopo.
- Una voce che dipende da un Windows reale resta aperta con il motivo; non si chiude per rispettare una scadenza.
- Modello: sonnet; opus solo dove la voce ha `perche_opus`.
