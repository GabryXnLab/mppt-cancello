import { useState } from 'preact/hooks';
import { isHestiaConfigured } from '@/core/api/hestia';
import { authMode, authToken, hasAal2, mustChangePassword } from '@/core/auth/store';
import { browserOffline } from '@/core/pwa/store';
import styles from './AuthSection.module.css';
import {
  MIN_PASSWORD_LENGTH,
  submitHestiaPasswordChange,
  translatePasswordError,
  validateNewPassword,
} from './passwordUtils';

export function PasswordChange() {
  const hestiaSession = authMode.value === 'hestia';
  // La password provvisoria si cambia anche prima del TOTP (Hestia non chiede aal2 su PUT /user).
  const temporary = mustChangePassword.value;
  const aal2 = hasAal2.value || temporary;
  const offline = browserOffline.value;

  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  const hestiaReady = isHestiaConfigured();

  // Come la Cassaforte TOTP: fuori da Hestia la sezione spiega perché, non sparisce.
  if (!hestiaSession) {
    return (
      <section class={styles.vault} aria-label="Cambio password">
        <header class={styles.sectionHead}>
          <div>
            <div class="label-tech">PASSWORD · PUT /AUTH/V1/USER</div>
            <h2 class={styles.sectionTitle}>Cambia password</h2>
          </div>
          <span class={styles.pill}>
            <span class={styles.pillDot} />
            SOLO ACCOUNT HESTIA
          </span>
        </header>
        <div class={styles.vaultBody}>
          <div class={styles.emptyBox}>
            <div class="label-tech">
              MODALITÀ ATTIVA: {authMode.value === 'demo' ? 'DEMO (SIMULATORE)' : 'TOKEN MACCHINA'}
            </div>
            <p class={styles.textMuted}>
              La password si cambia solo per gli account utente Hestia; token demo e token macchina
              non hanno una password.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const { mismatch, valid } = validateNewPassword(next, confirm);
  const canSubmit = hestiaReady && aal2 && !offline && !busy && valid;

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (!canSubmit || !authToken.value) return;
    setBusy(true);
    setFeedback(null);
    try {
      await submitHestiaPasswordChange(next, temporary);
      setNext('');
      setConfirm('');
      setFeedback({ text: 'Password cambiata. Dal prossimo accesso vale quella nuova.', isError: false });
    } catch (err) {
      setFeedback({
        text: translatePasswordError(err),
        isError: true,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class={styles.vault} aria-label="Cambio password">
      <header class={styles.sectionHead}>
        <div>
          <div class="label-tech">PASSWORD · PUT /AUTH/V1/USER</div>
          <h2 class={styles.sectionTitle}>Cambia password</h2>
        </div>
        <span class={`${styles.pill} ${aal2 ? styles.pillOk : styles.pillCaution}`}>
          <span class={styles.pillDot} />
          {temporary ? 'PASSWORD PROVVISORIA' : aal2 ? 'AAL2' : 'SERVE TOTP'}
        </span>
      </header>

      <div class={styles.vaultBody}>
        {!hestiaReady && (
          <div class={`${styles.diagBox} ${styles.diagBoxCaution}`}>
            <span class={styles.diagTitle}>Chiave anon Hestia non configurata</span>
            <p class={styles.diagText}>
              Senza <span class="mono">VITE_HESTIA_ANON_KEY</span> non è possibile cambiare la
              password dal browser.
            </p>
          </div>
        )}

        {!aal2 && (
          <p class={styles.textMuted}>
            Per cambiare la password attiva o conferma prima il TOTP nella Cassaforte MFA qui sopra:
            con la sola password la sessione è <span class="mono">aal1</span>.
          </p>
        )}

        {offline && (
          <p class={styles.textMuted} role="status">
            Dispositivo offline: serve una connessione di rete per salvare la nuova password su
            Hestia.
          </p>
        )}

        <form class={styles.form} onSubmit={handleSubmit}>
          <div class={styles.field}>
            <label class={styles.fieldLabel} for="pwd-new">
              Nuova password
            </label>
            <div class={styles.inputWrap}>
              <input
                id="pwd-new"
                class={styles.input}
                type={show ? 'text' : 'password'}
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                value={next}
                disabled={!aal2 || busy}
                onInput={(e) => setNext((e.target as HTMLInputElement).value)}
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
            <label class={styles.fieldLabel} for="pwd-confirm">
              Ripeti la nuova password
            </label>
            <div class={styles.inputWrap}>
              <input
                id="pwd-confirm"
                class={styles.input}
                type={show ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirm}
                disabled={!aal2 || busy}
                onInput={(e) => setConfirm((e.target as HTMLInputElement).value)}
                required
              />
            </div>
          </div>

          <div class={styles.rowBetween}>
            <p class={styles.textMuted}>
              {mismatch
                ? 'Le due password non coincidono.'
                : `Almeno ${MIN_PASSWORD_LENGTH} caratteri; Hestia rifiuta le password trapelate.`}
            </p>
            <button type="submit" class={styles.btnPrimary} disabled={!canSubmit}>
              {busy ? 'Salvataggio…' : 'Cambia password'}
            </button>
          </div>
        </form>

        {feedback && (
          <div class={`${styles.banner} ${feedback.isError ? styles.bannerCritical : styles.bannerOk}`} role="status">
            <div class={styles.bannerText}>{feedback.text}</div>
          </div>
        )}
      </div>
    </section>
  );
}
