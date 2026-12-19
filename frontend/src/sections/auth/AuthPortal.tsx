import { useState } from 'preact/hooks';
import { isHestiaConfigured } from '@/core/api/hestia';
import { authError, loginWithDemo, loginWithHestia, loginWithToken } from '@/core/auth/store';
import { browserOffline } from '@/core/pwa/store';
import styles from './AuthSection.module.css';

interface AuthPortalProps {
  embedded?: boolean;
  onCancelEmbedded?: () => void;
  onAuthenticated?: () => void;
}

type PortalChannel = 'hestia' | 'token';

function isCorsLikeMessage(msg: string): boolean {
  return /cors|cancello\.hestia\.metisnet\.dev|impossibile contattare hestia/i.test(msg);
}

export function AuthPortal({ embedded = false, onCancelEmbedded, onAuthenticated }: AuthPortalProps) {
  const [channel, setChannel] = useState<PortalChannel>('hestia');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState<'hestia' | 'demo' | 'token' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const hestiaReady = isHestiaConfigured();
  const offline = browserOffline.value;
  const activeError = localError || authError.value;
  const corsError = activeError ? isCorsLikeMessage(activeError) : false;

  const switchChannel = (next: PortalChannel) => {
    setChannel(next);
    setLocalError(null);
    authError.value = null;
  };

  const handleHestiaSubmit = async (e: Event) => {
    e.preventDefault();
    setLocalError(null);
    setBusy('hestia');
    const ok = await loginWithHestia(email, password);
    setBusy(null);
    if (ok) {
      setPassword('');
      onAuthenticated?.();
    }
  };

  const handleDemoLogin = async () => {
    setLocalError(null);
    setBusy('demo');
    const ok = await loginWithDemo();
    setBusy(null);
    if (ok) {
      onAuthenticated?.();
    }
  };

  const handleTokenSubmit = async (e: Event) => {
    e.preventDefault();
    setLocalError(null);
    if (!tokenInput.trim()) {
      setLocalError('Inserisci un token macchina valido.');
      return;
    }
    setBusy('token');
    const ok = await loginWithToken(tokenInput);
    setBusy(null);
    if (ok) {
      setTokenInput('');
      onAuthenticated?.();
    }
  };

  return (
    <div class={styles.monolith} aria-label="Portale di accesso">
      <span class={`${styles.monolithCorner} ${styles.cornerTl}`} aria-hidden="true" />
      <span class={`${styles.monolithCorner} ${styles.cornerTr}`} aria-hidden="true" />
      <span class={`${styles.monolithCorner} ${styles.cornerBl}`} aria-hidden="true" />
      <span class={`${styles.monolithCorner} ${styles.cornerBr}`} aria-hidden="true" />

      <div class={styles.portalPrimary}>
        <div class={styles.rowBetween}>
          <div>
            <div class="label-tech">
              {embedded ? 'CAMBIO CREDENZIALI' : 'PORTALE D’INGRESSO'}
            </div>
            <h2 class={styles.sectionTitle}>
              {channel === 'hestia' ? 'Accesso utente Hestia' : 'Accesso con token macchina'}
            </h2>
          </div>

          <div class={styles.headerStatusCluster}>
            <span class={`${styles.pill} ${hestiaReady ? styles.pillOk : styles.pillCaution}`}>
              <span class={styles.pillDot} />
              {hestiaReady ? 'HESTIA CONFIGURATO' : 'CHIAVE ANON ASSENTE'}
            </span>
            {embedded && onCancelEmbedded && (
              <button type="button" class={styles.btnSecondary} onClick={onCancelEmbedded}>
                Annulla
              </button>
            )}
          </div>
        </div>

        <div class={styles.channelSwitch} role="tablist" aria-label="Metodo di autenticazione">
          <button
            type="button"
            role="tab"
            aria-selected={channel === 'hestia'}
            class={`${styles.channelTab} ${channel === 'hestia' ? styles.channelTabActive : ''}`}
            onClick={() => switchChannel('hestia')}
          >
            Account Hestia
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={channel === 'token'}
            class={`${styles.channelTab} ${channel === 'token' ? styles.channelTabActive : ''}`}
            onClick={() => switchChannel('token')}
          >
            Token macchina
          </button>
        </div>

        {channel === 'hestia' ? (
          <form onSubmit={handleHestiaSubmit} class={styles.form}>
            {!hestiaReady && (
              <div class={`${styles.diagBox} ${styles.diagBoxCaution}`}>
                <span class={styles.diagTitle}>Build senza chiave anon Hestia</span>
                <p class={styles.diagText}>
                  <code>VITE_HESTIA_ANON_KEY</code> non è impostata in questa build: il login verso{' '}
                  <span class="mono">cancello.hestia.metisnet.dev</span> non è disponibile. Usa il
                  simulatore demo o un token macchina.
                </p>
              </div>
            )}

            <div class={styles.field}>
              <label class={styles.fieldLabel} for="auth-hestia-email">
                Indirizzo email
              </label>
              <div class={styles.inputWrap}>
                <input
                  id="auth-hestia-email"
                  class={styles.input}
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  placeholder="operatore@esempio.it"
                  value={email}
                  onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                  required
                />
              </div>
            </div>

            <div class={styles.field}>
              <label class={styles.fieldLabel} for="auth-hestia-password">
                Password
              </label>
              <div class={styles.inputWrap}>
                <input
                  id="auth-hestia-password"
                  class={styles.input}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••••••"
                  value={password}
                  onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                  required
                />
                <button
                  type="button"
                  class={styles.inputAction}
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Nascondi password' : 'Mostra password'}
                >
                  {showPassword ? 'Nascondi' : 'Mostra'}
                </button>
              </div>
            </div>

            <button
              type="submit"
              class={styles.btnPrimary}
              disabled={busy !== null || offline || !hestiaReady}
            >
              {busy === 'hestia'
                ? 'Verifica su Hestia…'
                : offline
                  ? 'Rete assente (offline)'
                  : !hestiaReady
                    ? 'Hestia non configurato'
                    : 'Accedi con Hestia'}
            </button>

            <p class={styles.noteDiscreet}>
              Gli account sono creati esclusivamente da un amministratore di sistema: iscrizione
              autonoma e recupero password via email sono disabilitati su Hestia.
            </p>
          </form>
        ) : (
          <form onSubmit={handleTokenSubmit} class={styles.form}>
            <div class={styles.field}>
              <label class={styles.fieldLabel} for="auth-machine-token">
                Token Bearer (mppt_...)
              </label>
              <div class={styles.inputWrap}>
                <input
                  id="auth-machine-token"
                  class={`${styles.input} mono`}
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  spellcheck={false}
                  placeholder="mppt_..."
                  value={tokenInput}
                  onInput={(e) => setTokenInput((e.target as HTMLInputElement).value)}
                  required
                />
                <button
                  type="button"
                  class={styles.inputAction}
                  onClick={() => setShowToken(!showToken)}
                  aria-label={showToken ? 'Nascondi token' : 'Mostra token'}
                >
                  {showToken ? 'Nascondi' : 'Mostra'}
                </button>
              </div>
            </div>

            <button type="submit" class={styles.btnPrimary} disabled={busy !== null || offline}>
              {busy === 'token'
                ? 'Verifica token…'
                : offline
                  ? 'Rete assente (offline)'
                  : 'Accedi con token macchina'}
            </button>

            <p class={styles.noteDiscreet}>
              I token macchina sono emessi da un amministratore nella sezione Accessi (ruolo massimo{' '}
              <span class="mono">operator</span>). Nessun fattore TOTP personale associato.
            </p>
          </form>
        )}

        {activeError && (
          <div class={`${styles.diagBox} ${corsError ? styles.diagBoxCaution : ''}`} role="alert">
            <span class={styles.diagTitle}>
              {corsError ? 'Blocco CORS o rete verso cancello.hestia.metisnet.dev' : 'Accesso rifiutato'}
            </span>
            <p class={styles.diagText}>{activeError}</p>
            {corsError && (
              <p class={styles.diagText}>
                Il browser richiede gli header CORS abilitati su{' '}
                <span class="mono">cancello.hestia.metisnet.dev</span> per l’origine corrente. Nel
                frattempo puoi entrare con la modalità Demo o un token macchina.
              </p>
            )}
          </div>
        )}
      </div>

      <aside class={styles.portalRail} aria-label="Accesso rapido simulatore">
        <div class={styles.demoCard}>
          <div class={styles.demoHeader}>
            <span class="label-tech">ACCESSO RAPIDO</span>
            <span class={styles.demoTag}>simulatore · operator</span>
          </div>
          <p class={styles.textMuted}>
            Entra nella demo accelerata del sito con dati solari simulati (×600). Nessun comando
            raggiunge il regolatore reale.
          </p>
          <button
            type="button"
            class={styles.btnAccentSolar}
            disabled={busy !== null}
            onClick={() => void handleDemoLogin()}
          >
            {busy === 'demo' ? 'Avvio simulatore…' : 'Entra in modalità Demo'}
          </button>
        </div>

        <div class={styles.field}>
          <span class="label-tech">ENDPOINT DI IDENTITÀ</span>
          <p class={styles.textMuted}>
            Hestia Auth: <span class="mono">cancello.hestia.metisnet.dev/auth/v1</span>
          </p>
          <p class={styles.textMuted}>
            API telemetria: stessa origine <span class="mono">/api/v1/</span> (JWT verificato da{' '}
            <span class="mono">mpptd</span>).
          </p>
        </div>
      </aside>
    </div>
  );
}
