import { useState } from 'preact/hooks';
import { authMe, currentRole, hestiaUser, logout } from '@/core/auth/store';
import { browserOffline } from '@/core/pwa/store';
import styles from './FirstAccessGate.module.css';
import {
  MIN_PASSWORD_LENGTH,
  submitHestiaPasswordChange,
  translatePasswordError,
  validateNewPassword,
} from './passwordUtils';

interface FirstAccessGateProps {
  /** Se l'utente ha già un ruolo assegnato in mpptd (`authStatus === 'authenticated'`). */
  hasRole: boolean;
  /** Modalità anteprima locale (`?__state=first_access` in demo) senza chiamate Hestia reali. */
  simulated?: boolean;
  /** Chiamato quando l'utente completa il flusso: `openTotp = true` porta a `/accesso`. */
  onContinue: (openTotp: boolean) => void;
}

export default function FirstAccessGate({
  hasRole,
  simulated = false,
  onContinue,
}: FirstAccessGateProps) {
  const [step, setStep] = useState<'password' | 'totp'>('password');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const offline = browserOffline.value;
  const user = hestiaUser.value;
  const me = authMe.value;
  const role = currentRole.value;

  const identityEmail =
    user?.email || (simulated ? 'mario@example.com' : me?.name || me?.sub || 'Account Hestia');
  const roleDisplay = hasRole && role ? role.toUpperCase() : 'IN ATTESA DI RUOLO';

  const { lengthOk, matchOk, mismatch, valid } = validateNewPassword(next, confirm);
  const canSubmit = !offline && !busy && valid;

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (!simulated) {
        await submitHestiaPasswordChange(next, true);
      }
      setNext('');
      setConfirm('');
      setStep('totp');
    } catch (err) {
      setError(translatePasswordError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class={styles.shell}>
      <main class={styles.frame} aria-labelledby="first-access-title">
        <div
          class={`${styles.accentBar} ${step === 'totp' ? styles.accentBarDone : ''}`}
          aria-hidden="true"
        />
        <span class={`${styles.corner} ${styles.tl}`} aria-hidden="true" />
        <span class={`${styles.corner} ${styles.tr}`} aria-hidden="true" />
        <span class={`${styles.corner} ${styles.bl}`} aria-hidden="true" />
        <span class={`${styles.corner} ${styles.br}`} aria-hidden="true" />

        <div class={styles.stepper} aria-label="Avanzamento primo accesso">
          <div
            class={`${styles.stepCell} ${
              step === 'password' ? styles.stepActive : styles.stepDone
            }`}
          >
            <span class={styles.stepDot} aria-hidden="true" />
            <span>01 · PASSWORD PERSONALE</span>
          </div>
          <div class={`${styles.stepCell} ${step === 'totp' ? styles.stepActive : ''}`}>
            <span class={styles.stepDot} aria-hidden="true" />
            <span>02 · PROTEZIONE TOTP</span>
          </div>
        </div>

        {step === 'password' ? (
          <div class={`${styles.body} ${styles.stepEnter}`} key="step-password">
            <header class={styles.head}>
              <div class={styles.kickerRow}>
                <span class="label-tech">CANCELLO SOLARE · PRIMO ACCESSO</span>
                <span class={`${styles.pill} ${simulated ? styles.pillAbsorb : styles.pillSolar}`}>
                  {simulated ? 'ANTEPRIMA DEMO' : 'PASSWORD PROVVISORIA'}
                </span>
              </div>
              <h1 id="first-access-title" class={styles.title}>
                Scegli la tua password personale
              </h1>
              <p class={styles.lead}>
                Sei entrato con la password provvisoria consegnata da un amministratore. Prima di
                usare l’app, sostituiscila con una password che conosci solo tu.
              </p>
            </header>

            <div class={styles.identityStrip}>
              <div class={styles.identityCell}>
                <span class="label-tech">ACCOUNT HESTIA</span>
                <span class={`${styles.identityVal} mono`}>{identityEmail}</span>
              </div>
              <div class={styles.identityCell}>
                <span class="label-tech">RUOLO APP</span>
                <span class={`${styles.identityVal} mono`}>{roleDisplay}</span>
              </div>
            </div>

            {offline && (
              <div class={`${styles.alertBox} ${styles.alertCaution}`} role="alert">
                Dispositivo offline: serve una connessione di rete per salvare la nuova password su
                Hestia.
              </div>
            )}

            <form class={styles.form} onSubmit={handleSubmit} noValidate>
              <div class={styles.field}>
                <label class={styles.fieldLabel} for="first-pwd-new">
                  Nuova password
                </label>
                <div class={styles.inputWrap}>
                  <input
                    id="first-pwd-new"
                    class={styles.input}
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={MIN_PASSWORD_LENGTH}
                    placeholder={`Almeno ${MIN_PASSWORD_LENGTH} caratteri`}
                    value={next}
                    disabled={busy || offline}
                    onInput={(e) => {
                      setNext((e.target as HTMLInputElement).value);
                      if (error) setError(null);
                    }}
                    required
                  />
                  <button
                    type="button"
                    class={styles.inputAction}
                    onClick={() => setShow(!show)}
                    aria-label={show ? 'Nascondi password' : 'Mostra password'}
                  >
                    {show ? 'Nascondi' : 'Mostra'}
                  </button>
                </div>
              </div>

              <div class={styles.field}>
                <label class={styles.fieldLabel} for="first-pwd-confirm">
                  Conferma nuova password
                </label>
                <div class={styles.inputWrap}>
                  <input
                    id="first-pwd-confirm"
                    class={styles.input}
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Ripeti la stessa password"
                    value={confirm}
                    disabled={busy || offline}
                    onInput={(e) => {
                      setConfirm((e.target as HTMLInputElement).value);
                      if (error) setError(null);
                    }}
                    required
                  />
                </div>
              </div>

              <div class={styles.checksGrid} aria-live="polite">
                <div class={`${styles.checkCell} ${lengthOk ? styles.checkOk : ''}`}>
                  <span>{lengthOk ? '✓' : '○'} Almeno {MIN_PASSWORD_LENGTH} caratteri</span>
                  <span class={`${styles.checkCount} tnum`}>
                    {Math.min(next.length, MIN_PASSWORD_LENGTH)}/{MIN_PASSWORD_LENGTH}
                  </span>
                </div>
                <div
                  class={`${styles.checkCell} ${
                    matchOk ? styles.checkOk : mismatch ? styles.checkErr : ''
                  }`}
                >
                  <span>
                    {matchOk
                      ? '✓ Le password coincidono'
                      : mismatch
                        ? '✕ Non coincidono'
                        : '○ Ripeti per conferma'}
                  </span>
                </div>
              </div>

              {error && (
                <div class={styles.alertBox} role="alert">
                  {error}
                </div>
              )}

              <div class={styles.actions}>
                <button type="submit" class={styles.btnPrimary} disabled={!canSubmit}>
                  {busy ? 'Salvataggio su Hestia…' : 'Salva password e prosegui'}
                </button>
                <button type="button" class={styles.btnGhost} disabled={busy} onClick={logout}>
                  Esci
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div class={`${styles.body} ${styles.stepEnter}`} key="step-totp">
            <header class={styles.head}>
              <div class={styles.kickerRow}>
                <span class="label-tech">CANCELLO SOLARE · PASSO COMPLETATO</span>
                <span class={`${styles.pill} ${styles.pillOk}`}>PASSWORD ATTIVA</span>
              </div>
              <h1 id="first-access-title" class={styles.title}>
                Password personale impostata
              </h1>
              <p class={styles.lead}>
                La password provvisoria è stata sostituita: dal prossimo accesso userai la password
                che hai appena scelto.
              </p>
            </header>

            <section class={styles.totpCard} aria-label="Consiglio attivazione TOTP">
              <span class="label-tech">PASSO CONSIGLIATO · SICUREZZA MFA</span>
              <h2 class={styles.totpTitle}>Attiva l’autenticazione a due fattori (TOTP)</h2>
              <p class={styles.lead}>
                {hasRole
                  ? 'Ti consigliamo di collegare subito un’app di autenticazione nella sezione Accesso: basta inquadrare un QR in 30 secondi.'
                  : 'Il tuo account è pronto ma non ha ancora un ruolo sul cancello. Appena un amministratore ti abilita, attiva il TOTP nella sezione Accesso.'}
              </p>
              <ul class={styles.totpList}>
                <li>Protegge l’account anche se la password viene smarrita.</li>
                <li>
                  Richiesto per comandi critici sul regolatore MPPT e per le operazioni admin.
                </li>
              </ul>
            </section>

            <div class={styles.actions}>
              {hasRole ? (
                <div class={styles.actionsPrimaryGroup}>
                  <button
                    type="button"
                    class={styles.btnPrimary}
                    onClick={() => onContinue(true)}
                  >
                    Attiva TOTP in Accesso
                  </button>
                  <button
                    type="button"
                    class={styles.btnSecondary}
                    onClick={() => onContinue(false)}
                  >
                    Prosegui all’app
                  </button>
                </div>
              ) : (
                <div class={styles.actionsPrimaryGroup}>
                  <button
                    type="button"
                    class={styles.btnPrimary}
                    onClick={() => onContinue(false)}
                  >
                    Continua
                  </button>
                  <button type="button" class={styles.btnGhost} onClick={logout}>
                    Esci
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
