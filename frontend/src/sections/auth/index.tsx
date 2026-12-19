import { useEffect, useState } from 'preact/hooks';
import { isHestiaConfigured } from '@/core/api/hestia';
import {
  authAgeSeconds,
  authError,
  authMe,
  authMode,
  authStatus,
  currentRole,
  hasAal2,
  isRecentAuth,
  loginWithDemo,
  loginWithHestia,
  logout,
  refreshIdentity,
} from '@/core/auth/store';
import {
  fmtAge,
  fmtDateTime,
  fmtDuration,
} from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { browserOffline } from '@/core/pwa/store';
import {
  appState,
  cachedAtTs,
  fromOfflineCache,
  isStale,
  nowSec,
  sampleAgeS,
  stateError,
  stateLoading,
} from '@/core/state/store';
import { AuthPortal } from './AuthPortal';
import { PasswordChange } from './PasswordChange';
import styles from './AuthSection.module.css';
import { PwaCenter } from './PwaCenter';
import { TotpVault } from './TotpVault';

const RECENT_WINDOW_S = 300;

function formatMmSs(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatKindLabel(kind: string | undefined): string {
  switch (kind) {
    case 'user':
      return 'Utente Hestia';
    case 'token':
      return 'Token macchina';
    default:
      return kind || 'Sconosciuto';
  }
}

function formatRoleNote(role: string | null): string {
  switch (role) {
    case 'admin':
      return 'Controllo completo: scritture, profili, sito, membri e token';
    case 'operator':
      return 'Lettura + comandi safe/caution e regole di sola notifica';
    case 'viewer':
      return 'Sola lettura di telemetria, storico, avvisi e registro';
    default:
      return 'Nessun ruolo operativo assegnato su questo sito';
  }
}

export default function AuthSection() {
  const status = authStatus.value;
  const isAuth = status === 'authenticated';
  const me = authMe.value;
  const mode = authMode.value;
  const role = currentRole.value;
  const aal2 = hasAal2.value;
  const ageS = authAgeSeconds.value;
  const recent = isRecentAuth.value;
  const offline = browserOffline.value;
  const stale = isStale.value;
  const memOffline = fromOfflineCache.value;
  const scenario = getMockScenario();
  const loadingState = stateLoading.value || scenario === 'loading';
  const errTelemetria = stateError.value;
  const sampleAge = sampleAgeS.value;
  const cacheTs = cachedAtTs.value;
  const clockNow = nowSec.value;

  const [switchPortalOpen, setSwitchPortalOpen] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthEmail, setReauthEmail] = useState('');
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthShowPwd, setReauthShowPwd] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const [reauthFeedback, setReauthFeedback] = useState<{ text: string; isError: boolean } | null>(
    null,
  );
  const [refreshingMe, setRefreshingMe] = useState(false);

  // Chiude eventuali cassetti aperti se cambia lo stato autenticazione
  useEffect(() => {
    if (!isAuth) {
      setSwitchPortalOpen(false);
      setReauthOpen(false);
    }
  }, [isAuth]);

  const handleRefreshMe = async () => {
    setRefreshingMe(true);
    setReauthFeedback(null);
    await refreshIdentity();
    setRefreshingMe(false);
  };

  const handleReauthHestia = async (e: Event) => {
    e.preventDefault();
    setReauthBusy(true);
    setReauthFeedback(null);
    const ok = await loginWithHestia(reauthEmail, reauthPassword);
    setReauthBusy(false);
    if (ok) {
      setReauthPassword('');
      setReauthOpen(false);
      setReauthFeedback({
        text: 'Riautenticazione completata: finestra accesso recente riavviata a 05:00.',
        isError: false,
      });
    } else {
      setReauthFeedback({
        text: authError.value || 'Riautenticazione non riuscita.',
        isError: true,
      });
    }
  };

  const handleReauthDemo = async () => {
    setReauthBusy(true);
    setReauthFeedback(null);
    const ok = await loginWithDemo();
    setReauthBusy(false);
    setReauthFeedback({
      text: ok
        ? 'Sessione simulatore ricaricata.'
        : authError.value || 'Verifica demo non riuscita.',
      isError: !ok,
    });
  };

  // --- Vista non autenticata (standalone fuori da AppShell) ---
  if (!isAuth) {
    return (
      <div class={styles.standaloneShell}>
        <div class={styles.standaloneInner}>
          <header class={styles.headerBar}>
            <div>
              <div class={styles.kickerRow}>
                <span class="label-tech">CANCELLO SOLARE · MPPT AP60C</span>
                <span class={`${styles.pill} ${offline ? styles.pillCritical : styles.pillOk}`}>
                  <span class={styles.pillDot} />
                  {offline ? 'OFFLINE' : 'ONLINE'}
                </span>
              </div>
              <h1 class={styles.title}>Accesso, Identità & PWA</h1>
              <p class={styles.subtitle}>
                Telemetria fotovoltaica e controllo sicuro del regolatore del cancello.
              </p>
            </div>

            {status !== 'unauthenticated' && (
              <span class={`${styles.pill} ${styles.pillCaution}`}>
                STATO: {status.toUpperCase()}
              </span>
            )}
          </header>

          {status === 'expired' && (
            <div class={`${styles.banner} ${styles.bannerCaution}`} role="alert">
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>Sessione scaduta</span>
                <span class={styles.bannerDetail}>
                  {authError.value || 'Effettua nuovamente l’accesso per continuare.'}
                </span>
              </div>
            </div>
          )}

          {status === 'no_role' && (
            <div class={`${styles.banner} ${styles.bannerCaution}`} role="alert">
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>Account autenticato senza ruolo</span>
                <span class={styles.bannerDetail}>
                  Chiedi a un amministratore di assegnarti un ruolo nella sezione Accessi oppure
                  entra con un’altra credenziale.
                </span>
              </div>
            </div>
          )}

          <AuthPortal />

          <PwaCenter />
        </div>
      </div>
    );
  }

  // Calcoli timer accesso recente (iat)
  const remainingRecentS = ageS !== null ? Math.max(0, RECENT_WINDOW_S - ageS) : null;
  const recentRatio =
    remainingRecentS !== null ? Math.max(0, Math.min(1, remainingRecentS / RECENT_WINDOW_S)) : 0;
  const recentFillColor =
    remainingRecentS === null
      ? 'var(--ink-muted)'
      : remainingRecentS === 0
        ? 'var(--risk-danger)'
        : remainingRecentS <= 60
          ? 'var(--risk-caution)'
          : 'var(--energy-float)';

  const hestiaReady = isHestiaConfigured();

  return (
    <div class={styles.page}>
      <header class={styles.headerBar}>
        <div>
          <div class="label-tech">IDENTITÀ, MFA & APP OFFLINE</div>
          <h1 class={styles.title}>Sessione attiva & Centro PWA</h1>
          <p class={styles.subtitle}>
            Passaporto operatore, finestra accesso recente, cassaforte TOTP e stato offline.
          </p>
        </div>

        <div class={styles.headerStatusCluster}>
          <span
            class={`${styles.pill} ${
              mode === 'hestia'
                ? styles.pillAbsorb
                : mode === 'demo'
                  ? styles.pillSolar
                  : ''
            }`}
          >
            <span class={styles.pillDot} />
            {mode === 'demo'
              ? `simulatore · ${role || 'operator'}`
              : mode === 'hestia'
                ? 'ACCOUNT HESTIA'
                : 'TOKEN MACCHINA'}
          </span>
          {me?.aal && (
            <span class={`${styles.pill} ${aal2 ? styles.pillOk : styles.pillCaution}`}>
              <span class={styles.pillDot} />
              {aal2 ? 'AAL2' : me.aal.toUpperCase()}
            </span>
          )}
        </div>
      </header>

      {/* Banner di stato trasversali: loading, error, stale/offline, empty */}
      {(loadingState || errTelemetria || stale || offline || memOffline || scenario === 'empty') && (
        <div class={styles.bannerStack}>
          {loadingState && (
            <div class={`${styles.banner} ${styles.bannerInfo}`} role="status">
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>Sincronizzazione telemetria in corso…</span>
                <span class={styles.bannerDetail}>
                  Identità e preferenze locali restano accessibili durante l’attesa del server.
                </span>
              </div>
              <span class={`${styles.pill} ${styles.pillAbsorb}`}>LOADING</span>
            </div>
          )}

          {errTelemetria && (
            <div class={`${styles.banner} ${styles.bannerCritical}`} role="alert">
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>Errore collegamento backend mpptd</span>
                <span class={styles.bannerDetail}>{errTelemetria}</span>
              </div>
              <span class={`${styles.pill} ${styles.pillCritical}`}>ERRORE</span>
            </div>
          )}

          {(offline || memOffline || stale) && !loadingState && (
            <div
              class={`${styles.banner} ${offline ? styles.bannerCritical : styles.bannerCaution}`}
              role="status"
            >
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>
                  {offline
                    ? 'Dispositivo offline: funzioni di autenticazione remota sospese'
                    : memOffline
                      ? 'Telemetria letta dalla cache offline'
                      : 'Telemetria non aggiornata (stale)'}
                </span>
                <span class={styles.bannerDetail}>
                  {memOffline && cacheTs
                    ? `Ultima lettura salvata ${fmtAge(Math.max(0, clockNow - cacheTs))}.`
                    : sampleAge !== null
                      ? `Ultimo campione ricevuto ${fmtAge(sampleAge)}.`
                      : 'Nessun campione fresco disponibile dal sito.'}
                </span>
              </div>
              <span class={`${styles.pill} ${offline ? styles.pillCritical : styles.pillCaution}`}>
                {offline ? 'OFFLINE' : 'STALE'}
              </span>
            </div>
          )}

          {scenario === 'empty' && !appState.value?.sample && (
            <div class={`${styles.banner} ${styles.bannerInfo}`}>
              <div class={styles.bannerText}>
                <span class={styles.bannerTitle}>Stato telemetrico vuoto</span>
                <span class={styles.bannerDetail}>
                  Il sito non ha ancora campioni in memoria; la sessione e le impostazioni PWA sono
                  comunque attive.
                </span>
              </div>
              <span class={styles.pill}>EMPTY</span>
            </div>
          )}
        </div>
      )}

      {/* Passaporto Identità e Timer iat */}
      <section class={styles.passport} aria-label="Identità e sessione attiva">
        <div class={styles.passportTop}>
          <div class={styles.identityCol}>
            <div>
              <div class="label-tech">PASSAPORTO OPERATORE (/ME)</div>
              <div class={styles.identityNameRow}>
                <h2 class={styles.identityName}>
                  {me ? me.name || me.sub || 'Identità autenticata' : 'Sessione in cache locale'}
                </h2>
                {me?.id != null && <span class="label-tech tnum">#{me.id}</span>}
              </div>
              <p class={styles.textMuted}>{formatRoleNote(role)}</p>
            </div>

            {me ? (
              <div class={styles.specGrid}>
                <div class={styles.specCell}>
                  <span class="label-tech">TIPO (KIND)</span>
                  <span class={styles.specValue}>{formatKindLabel(me.kind)}</span>
                  <span class={`${styles.specSub} mono`}>{me.kind}</span>
                </div>

                <div class={styles.specCell}>
                  <span class="label-tech">RUOLO</span>
                  <span class={`${styles.specValue} mono`}>{me.role || 'nessuno'}</span>
                  <span class={styles.specSub}>
                    {role === 'admin'
                      ? 'Livello massimo'
                      : role === 'operator'
                        ? 'Comandi base'
                        : role === 'viewer'
                          ? 'Sola lettura'
                          : 'In attesa'}
                  </span>
                </div>

                <div class={styles.specCell}>
                  <span class="label-tech">LIVELLO MFA</span>
                  <span
                    class={`${styles.specValue} mono`}
                    style={{
                      color: aal2
                        ? 'var(--energy-float)'
                        : me.aal === 'aal1'
                          ? 'var(--risk-caution)'
                          : 'var(--ink-primary)',
                    }}
                  >
                    {me.aal || '—'}
                  </span>
                  <span class={styles.specSub}>
                    {aal2
                      ? 'Pronto per critical'
                      : mode === 'hestia'
                        ? 'Serve TOTP per critical'
                        : 'Dipende da token'}
                  </span>
                </div>

                <div class={styles.specCell}>
                  <span class="label-tech">SOGGETTO (SUB)</span>
                  <span class={`${styles.specValue} mono`}>{me.sub || '—'}</span>
                  <span class={styles.specSub}>
                    {me.iat ? `Auth: ${fmtDateTime(me.iat)}` : 'iat assente'}
                  </span>
                </div>
              </div>
            ) : (
              <div class={styles.emptyBox}>
                <span class="label-tech">DATI /ME NON ANCORA CARICATI</span>
                <p class={styles.textMuted}>
                  Il token locale è presente ma il server non ha ancora restituito{' '}
                  <span class="mono">/api/v1/me</span>. Verifica il collegamento o aggiorna la
                  sessione.
                </p>
              </div>
            )}
          </div>

          {/* Cronometro Accesso Recente (<= 5 min da iat) */}
          <div class={styles.iatPanel}>
            <div class={styles.iatHeader}>
              <span class="label-tech">FINESTRA ACCESSO RECENTE (≤ 5 MIN)</span>
              <span
                class={`${styles.pill} ${
                  ageS === null
                    ? ''
                    : recent
                      ? remainingRecentS !== null && remainingRecentS <= 60
                        ? styles.pillCaution
                        : styles.pillOk
                      : styles.pillCritical
                }`}
              >
                <span class={styles.pillDot} />
                {ageS === null ? 'N/D' : recent ? 'FINESTRA ATTIVA' : 'SCADUTA'}
              </span>
            </div>

            <div class={styles.iatReadout}>
              <div>
                <div
                  class={`${styles.iatTimerBig} tnum`}
                  style={{ color: recentFillColor }}
                >
                  {remainingRecentS === null
                    ? '—:—'
                    : remainingRecentS > 0
                      ? formatMmSs(remainingRecentS)
                      : '00:00'}
                </div>
                <div class={`${styles.specSub} tnum`}>
                  {ageS !== null
                    ? `Età dell’accesso${mode === 'hestia' ? ' (password/TOTP)' : ' (iat)'}: ${fmtDuration(ageS)}`
                    : mode === 'hestia'
                      ? 'Il token non indica l’ultimo accesso (amr)'
                      : 'Timestamp iat non fornito dal token'}
                </div>
              </div>

              {me?.iat && (
                <div class={`${styles.specSub} tnum`} style={{ textAlign: 'right' }}>
                  Emissione
                  <br />
                  {fmtDateTime(me.iat)}
                </div>
              )}
            </div>

            <div class={styles.iatTrackWrap}>
              <div class={styles.iatTrack} aria-hidden="true">
                <div
                  class={styles.iatFill}
                  style={{
                    backgroundColor: recentFillColor,
                    transform: `scaleX(${recentRatio})`,
                  }}
                />
              </div>
              <div class={styles.iatTicks} aria-hidden="true">
                <span>0m</span>
                <span>1m</span>
                <span>2m</span>
                <span>3m</span>
                <span>4m</span>
                <span>5m</span>
              </div>
            </div>

            <p class={styles.textMuted}>
              Le azioni di classe <span class="mono">danger</span> e{' '}
              <span class="mono">critical</span> richiedono un’autenticazione eseguita negli
              ultimi 5 minuti.
            </p>
          </div>
        </div>

        <div class={styles.passportActions}>
          <div class={styles.actionGroup}>
            <button
              type="button"
              class={!recent && mode === 'hestia' ? styles.btnAccentSolar : styles.btnSecondary}
              onClick={() => {
                setReauthOpen(!reauthOpen);
                setReauthFeedback(null);
              }}
            >
              {reauthOpen ? 'Chiudi riautenticazione' : 'Riautenticati ora'}
            </button>

            <button
              type="button"
              class={styles.btnSecondary}
              onClick={() => setSwitchPortalOpen(!switchPortalOpen)}
            >
              {switchPortalOpen ? 'Nascondi cambio credenziali' : 'Cambia credenziali'}
            </button>

            <button
              type="button"
              class={styles.btnSecondary}
              disabled={refreshingMe || offline}
              onClick={() => void handleRefreshMe()}
            >
              {refreshingMe ? 'Aggiorno /me…' : 'Ricontrolla /me'}
            </button>
          </div>

          <button type="button" class={styles.btnDanger} onClick={logout}>
            Disconnetti
          </button>
        </div>

        {/* Pannello inline Riautenticati ora */}
        {reauthOpen && (
          <div class={styles.reauthDrawer} aria-label="Riautenticazione inline">
            <div class={styles.rowBetween}>
              <div>
                <div class="label-tech">RIAUTENTICAZIONE RAPIDA</div>
                <div class={styles.factorName}>Rinnova la finestra di accesso recente</div>
              </div>
              <button
                type="button"
                class={styles.btnSecondary}
                onClick={() => setReauthOpen(false)}
              >
                Chiudi
              </button>
            </div>

            {mode === 'hestia' ? (
              <form class={styles.form} onSubmit={handleReauthHestia}>
                {!hestiaReady && (
                  <div class={`${styles.diagBox} ${styles.diagBoxCaution}`}>
                    <span class={styles.diagTitle}>Chiave anon Hestia assente</span>
                    <p class={styles.diagText}>
                      Configura <span class="mono">VITE_HESTIA_ANON_KEY</span> per rinnovare la
                      sessione su Hestia.
                    </p>
                  </div>
                )}

                <div class={styles.guideGrid}>
                  <div class={styles.field}>
                    <label class={styles.fieldLabel} for="reauth-email">
                      Email account Hestia
                    </label>
                    <div class={styles.inputWrap}>
                      <input
                        id="reauth-email"
                        class={styles.input}
                        type="email"
                        autoComplete="username"
                        placeholder="operatore@esempio.it"
                        value={reauthEmail}
                        onInput={(e) => setReauthEmail((e.target as HTMLInputElement).value)}
                        required
                      />
                    </div>
                  </div>

                  <div class={styles.field}>
                    <label class={styles.fieldLabel} for="reauth-password">
                      Password
                    </label>
                    <div class={styles.inputWrap}>
                      <input
                        id="reauth-password"
                        class={styles.input}
                        type={reauthShowPwd ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="••••••••••••"
                        value={reauthPassword}
                        onInput={(e) => setReauthPassword((e.target as HTMLInputElement).value)}
                        required
                      />
                      <button
                        type="button"
                        class={styles.inputAction}
                        onClick={() => setReauthShowPwd(!reauthShowPwd)}
                      >
                        {reauthShowPwd ? 'Nascondi' : 'Mostra'}
                      </button>
                    </div>
                  </div>
                </div>

                <div class={styles.rowBetween}>
                  <p class={styles.textMuted}>
                    Dopo il rinnovo con password, la sessione riparte da{' '}
                    <span class="mono">aal1</span>: se esegui azioni critiche conferma poi il
                    codice TOTP nella Cassaforte qui sotto.
                  </p>
                  <button
                    type="submit"
                    class={styles.btnPrimary}
                    disabled={reauthBusy || offline || !hestiaReady}
                  >
                    {reauthBusy ? 'Verifica…' : 'Conferma identità adesso'}
                  </button>
                </div>
              </form>
            ) : mode === 'demo' ? (
              <div class={styles.rowBetween}>
                <p class={styles.textMuted}>
                  In modalità <span class="mono">simulatore · {role || 'operator'}</span> la sessione usa il
                  token dimostrativo locale; puoi forzare la rilettura dell’identità dal backend
                  demo.
                </p>
                <button
                  type="button"
                  class={styles.btnAccentSolar}
                  disabled={reauthBusy}
                  onClick={() => void handleReauthDemo()}
                >
                  {reauthBusy ? 'Aggiornamento…' : 'Ricarica sessione demo'}
                </button>
              </div>
            ) : (
              <div class={styles.rowBetween}>
                <p class={styles.textMuted}>
                  I token macchina non supportano il rinnovo via password. Puoi verificare{' '}
                  <span class="mono">/me</span> oppure passare a un altro token o account Hestia con
                  «Cambia credenziali».
                </p>
                <button
                  type="button"
                  class={styles.btnSecondary}
                  disabled={refreshingMe || offline}
                  onClick={() => void handleRefreshMe()}
                >
                  {refreshingMe ? 'Verifico…' : 'Riverifica /me'}
                </button>
              </div>
            )}

            {reauthFeedback && (
              <div
                class={`${styles.banner} ${
                  reauthFeedback.isError ? styles.bannerCritical : styles.bannerOk
                }`}
                role="status"
              >
                <div class={styles.bannerText}>
                  <span class={styles.bannerDetail}>{reauthFeedback.text}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Portale cambio credenziali inline quando richiesto */}
      {switchPortalOpen && (
        <AuthPortal
          embedded
          onCancelEmbedded={() => setSwitchPortalOpen(false)}
          onAuthenticated={() => setSwitchPortalOpen(false)}
        />
      )}

      {/* Griglia asimmetrica principale: Sicurezza (TOTP + password) + Centro PWA/Offline */}
      <div class={styles.workspaceGrid}>
        <div class={styles.workspaceColumn}>
          <TotpVault />
          <PasswordChange />
        </div>
        <PwaCenter />
      </div>
    </div>
  );
}
