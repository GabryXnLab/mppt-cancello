import { refreshIdentity, authError, authStatus, logout } from '../core/auth/store';
import { appState, refreshState, stateError } from '../core/state/store';
import styles from './GlobalStates.module.css';

interface GlobalStateProps {
  mode: 'booting' | 'no_role' | 'expired' | 'unreachable';
}

export function GlobalStateView({ mode }: GlobalStateProps) {
  if (mode === 'booting') {
    return (
      <div class={styles.container}>
        <div class={styles.monolith}>
          <div class={styles.pulseDot} />
          <span class="label-tech">CONNESSIONE AL REGOLATORE MPPT…</span>
        </div>
      </div>
    );
  }

  if (mode === 'no_role') {
    return (
      <div class={styles.container}>
        <div class={styles.panel}>
          <span class="label-tech">ACCESSO IN ATTESA</span>
          <h1 class={styles.title}>Ruolo non ancora assegnato</h1>
          <p class={styles.desc}>
            Il tuo account è autenticato, ma non ha ancora un ruolo su questo cancello. Chiedi a un
            amministratore di abilitarti dalla sezione Accessi.
          </p>
          <div class={styles.actions}>
            <button type="button" class={styles.btnPrimary} onClick={() => void refreshIdentity()}>
              Ricontrolla stato
            </button>
            <button type="button" class={styles.btnSecondary} onClick={logout}>
              Esci
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'expired') {
    return (
      <div class={styles.container}>
        <div class={styles.panel}>
          <span class="label-tech">SESSIONE SCADUTA</span>
          <h1 class={styles.title}>Autenticazione richiesta</h1>
          <p class={styles.desc}>
            {authError.value || 'La sessione è scaduta o il token non è più valido.'}
          </p>
          <div class={styles.actions}>
            <button
              type="button"
              class={styles.btnPrimary}
              onClick={() => {
                authStatus.value = 'unauthenticated';
              }}
            >
              Vai all'accesso
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class={styles.container}>
      <div class={styles.panel}>
        <span class="label-tech">COLLEGAMENTO ASSENTE</span>
        <h1 class={styles.title}>Server non raggiungibile</h1>
        <p class={styles.desc}>
          {stateError.value ||
            'Nessuna risposta da mpptd e nessuna lettura precedente salvata in cache.'}
        </p>
        {appState.value && (
          <p class={styles.desc}>È disponibile l'ultima lettura salvata offline.</p>
        )}
        <div class={styles.actions}>
          <button type="button" class={styles.btnPrimary} onClick={() => void refreshState()}>
            Riprova ora
          </button>
        </div>
      </div>
    </div>
  );
}
