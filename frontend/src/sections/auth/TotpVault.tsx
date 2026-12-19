import { useEffect, useRef, useState } from 'preact/hooks';
import {
  HestiaError,
  hestiaChallengeFactor,
  hestiaEnrollTotpFresh,
  hestiaGetUser,
  hestiaUnenrollFactor,
  hestiaVerifyFactor,
  isHestiaConfigured,
  type HestiaEnrollTotpResponse,
  type HestiaFactor,
} from '@/core/api/hestia';
import {
  authError,
  authMode,
  authToken,
  hasAal2,
  hestiaFactors,
  refreshIdentity,
  upgradeToAal2,
} from '@/core/auth/store';
import { persistSession } from '@/core/auth/token';
import { getMockScenario } from '@/core/mock/scenarios';
import { browserOffline } from '@/core/pwa/store';
import styles from './AuthSection.module.css';
import { buildSafeQrImageSrc } from './svgSanitize';

function formatShortId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

function formatCreatedAt(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(ms));
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback sotto
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function normalizeOtp(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function TotpVault() {
  const mode = authMode.value;
  const token = authToken.value;
  const aal2 = hasAal2.value;
  const factors = hestiaFactors.value;
  const offline = browserOffline.value;
  const hestiaReady = isHestiaConfigured();
  const scenario = getMockScenario();

  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [loadingFactors, setLoadingFactors] = useState(false);
  const [vaultError, setVaultError] = useState<{ title: string; detail: string; isCors: boolean } | null>(
    null,
  );
  const [vaultSuccess, setVaultSuccess] = useState<string | null>(null);

  // Verifica 6 cifre per salire ad aal2 (o completare un fattore non verificato)
  const [verifyTargetId, setVerifyTargetId] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifying, setVerifying] = useState(false);

  // Iscrizione nuovo fattore TOTP
  const [enrollName, setEnrollName] = useState('Cancello TOTP');
  const [enrolling, setEnrolling] = useState(false);
  const [enrollData, setEnrollData] = useState<HestiaEnrollTotpResponse | null>(null);
  const [enrollCode, setEnrollCode] = useState('');
  const [confirmingEnroll, setConfirmingEnroll] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'secret' | 'uri' | null>(null);

  // Disiscrizione con conferma inline
  const [confirmUnenrollId, setConfirmUnenrollId] = useState<string | null>(null);
  const [unenrollingId, setUnenrollingId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncFactors = async () => {
    if (mode !== 'hestia' || !token || !hestiaReady || offline) return;
    if (scenario === 'loading' || scenario === 'error' || scenario === 'empty') return;
    setLoadingFactors(true);
    setVaultError(null);
    try {
      const user = await hestiaGetUser(token);
      if (!mountedRef.current) return;
      hestiaFactors.value = user.factors || [];
      setUserEmail(user.email || null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof HestiaError) {
        setVaultError({
          title: err.isCorsOrNetwork
            ? 'Hestia non raggiungibile dal browser'
            : 'Errore lettura fattori TOTP',
          detail: err.message,
          isCors: err.isCorsOrNetwork,
        });
      } else {
        setVaultError({
          title: 'Errore lettura fattori TOTP',
          detail: err instanceof Error ? err.message : 'Richiesta non riuscita',
          isCors: false,
        });
      }
    } finally {
      if (mountedRef.current) setLoadingFactors(false);
    }
  };

  useEffect(() => {
    if (mode === 'hestia' && token && hestiaReady && !offline) {
      void syncFactors();
    } else {
      setVaultError(null);
      setEnrollData(null);
    }
  }, [mode, token, hestiaReady, offline]);

  if (mode !== 'hestia') {
    return (
      <section
        class={styles.vault}
        aria-label="Cassaforte MFA TOTP"
      >
        <header class={styles.sectionHead}>
          <div>
            <div class="label-tech">CASSAFORTE MFA TOTP</div>
            <h2 class={styles.sectionTitle}>Verifica a due fattori (GoTrue)</h2>
          </div>
          <span class={`${styles.pill} ${aal2 ? styles.pillOk : ''}`}>
            <span class={styles.pillDot} />
            {aal2 ? 'AAL2 SIMULATO' : 'SOLO ACCOUNT HESTIA'}
          </span>
        </header>

        <div class={styles.vaultBody}>
          <div class={styles.emptyBox}>
            <div class="label-tech">
              MODALITÀ ATTIVA: {mode === 'demo' ? 'DEMO (SIMULATORE)' : 'TOKEN MACCHINA'}
            </div>
            <p class={styles.textMuted}>
              {mode === 'demo'
                ? 'L’iscrizione e la verifica dei fattori TOTP (/auth/v1/factors) si applicano esclusivamente agli account utente Hestia.'
                : 'I token macchina hanno ruolo e scadenza fissati all’emissione e non possiedono fattori TOTP personali su Hestia.'}
            </p>
            {aal2 && (
              <p class={styles.textMuted}>
                Lo scenario di collaudo <span class="mono">admin</span> simula già il livello{' '}
                <span class="mono">aal2</span> per consentire la verifica delle azioni critiche.
              </p>
            )}
          </div>
        </div>
      </section>
    );
  }

  const verifiedFactors = factors.filter((f) => f.status === 'verified');
  const safeQrSrc = enrollData ? buildSafeQrImageSrc(enrollData.totp.qr_code) : null;

  const handleStartEnroll = async (e: Event) => {
    e.preventDefault();
    if (!token) return;
    setVaultError(null);
    setVaultSuccess(null);
    setEnrolling(true);
    try {
      const label = enrollName.trim() || 'Cancello TOTP';
      const resp = await hestiaEnrollTotpFresh(token, label, factors);
      if (!mountedRef.current) return;
      setEnrollData(resp);
      setEnrollCode('');
      setConfirmUnenrollId(null);
      setVerifyTargetId(null);
      void syncFactors();
    } catch (err) {
      if (!mountedRef.current) return;
      setVaultError({
        title: 'Avvio iscrizione TOTP fallito',
        detail: err instanceof Error ? err.message : 'Impossibile generare il segreto TOTP',
        isCors: err instanceof HestiaError ? err.isCorsOrNetwork : false,
      });
    } finally {
      if (mountedRef.current) setEnrolling(false);
    }
  };

  const handleConfirmEnroll = async (e: Event) => {
    e.preventDefault();
    if (!token || !enrollData) return;
    const code = normalizeOtp(enrollCode);
    if (code.length !== 6) {
      setVaultError({
        title: 'Codice incompleto',
        detail: 'Inserisci esattamente 6 cifre dall’app di autenticazione.',
        isCors: false,
      });
      return;
    }
    setVaultError(null);
    setConfirmingEnroll(true);
    try {
      const challenge = await hestiaChallengeFactor(token, enrollData.id);
      const session = await hestiaVerifyFactor(token, enrollData.id, challenge.id, code);
      persistSession(session.access_token, 'hestia', session.refresh_token);
      await refreshIdentity();
      if (!mountedRef.current) return;
      const freshUser = await hestiaGetUser(session.access_token).catch(() => null);
      if (freshUser && mountedRef.current) {
        hestiaFactors.value = freshUser.factors || [];
      }
      setEnrollData(null);
      setEnrollCode('');
      setVaultSuccess('Fattore TOTP confermato e attivato: la sessione è ora al livello aal2.');
    } catch (err) {
      if (!mountedRef.current) return;
      setVaultError({
        title: 'Verifica codice di iscrizione fallita',
        detail: err instanceof Error ? err.message : 'Codice TOTP non valido o scaduto',
        isCors: err instanceof HestiaError ? err.isCorsOrNetwork : false,
      });
    } finally {
      if (mountedRef.current) setConfirmingEnroll(false);
    }
  };

  const handleCancelEnroll = async () => {
    const pendingId = enrollData?.id;
    setEnrollData(null);
    setEnrollCode('');
    if (pendingId && token && !offline) {
      try {
        await hestiaUnenrollFactor(token, pendingId);
        await syncFactors();
      } catch {
        // L'utente può comunque rimuoverlo dalla lista se resta unverified
      }
    }
  };

  const handleVerifyFactor = async (e: Event, factor: HestiaFactor) => {
    e.preventDefault();
    if (!token) return;
    const code = normalizeOtp(verifyCode);
    if (code.length !== 6) {
      setVaultError({
        title: 'Codice incompleto',
        detail: 'Inserisci un codice TOTP a 6 cifre.',
        isCors: false,
      });
      return;
    }
    setVaultError(null);
    setVaultSuccess(null);
    setVerifying(true);
    try {
      let ok = false;
      if (factor.status === 'verified') {
        ok = await upgradeToAal2(factor.id, code);
        if (!ok && authError.value) {
          throw new Error(authError.value);
        }
      } else {
        const challenge = await hestiaChallengeFactor(token, factor.id);
        const session = await hestiaVerifyFactor(token, factor.id, challenge.id, code);
        persistSession(session.access_token, 'hestia', session.refresh_token);
        ok = await refreshIdentity();
      }
      if (!mountedRef.current) return;
      if (ok) {
        setVerifyTargetId(null);
        setVerifyCode('');
        setVaultSuccess('Verifica TOTP riuscita: sessione elevata a livello aal2.');
        void syncFactors();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setVaultError({
        title: 'Verifica TOTP non riuscita',
        detail: err instanceof Error ? err.message : 'Codice TOTP errato',
        isCors: err instanceof HestiaError ? err.isCorsOrNetwork : false,
      });
    } finally {
      if (mountedRef.current) setVerifying(false);
    }
  };

  const handleConfirmUnenroll = async (factorId: string) => {
    if (!token) return;
    setVaultError(null);
    setVaultSuccess(null);
    setUnenrollingId(factorId);
    try {
      await hestiaUnenrollFactor(token, factorId);
      if (!mountedRef.current) return;
      setConfirmUnenrollId(null);
      if (verifyTargetId === factorId) setVerifyTargetId(null);
      await syncFactors();
      await refreshIdentity();
      if (mountedRef.current) {
        setVaultSuccess('Fattore TOTP rimosso dall’account.');
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setVaultError({
        title: 'Disiscrizione TOTP non riuscita',
        detail: err instanceof Error ? err.message : 'Impossibile rimuovere il fattore',
        isCors: err instanceof HestiaError ? err.isCorsOrNetwork : false,
      });
    } finally {
      if (mountedRef.current) setUnenrollingId(null);
    }
  };

  const handleCopy = async (kind: 'secret' | 'uri', value: string) => {
    const ok = await copyText(value);
    if (ok) {
      setCopiedKey(kind);
      window.setTimeout(() => {
        if (mountedRef.current) setCopiedKey(null);
      }, 2400);
    }
  };

  return (
    <section
      class={`${styles.vault} ${aal2 ? styles.vaultAal2 : styles.vaultAal1}`}
      aria-label="Cassaforte MFA TOTP"
    >
      <header class={styles.sectionHead}>
        <div>
          <div class="label-tech">CASSAFORTE MFA TOTP · /AUTH/V1/FACTORS</div>
          <h2 class={styles.sectionTitle}>
            Autenticazione a due fattori {userEmail ? `· ${userEmail}` : ''}
          </h2>
        </div>

        <div class={styles.headerStatusCluster}>
          <span class={`${styles.pill} ${aal2 ? styles.pillOk : styles.pillCaution}`}>
            <span class={styles.pillDot} />
            {aal2 ? 'LIVELLO AAL2 ATTIVO' : 'LIVELLO AAL1'}
          </span>
          <button
            type="button"
            class={styles.btnSecondary}
            disabled={loadingFactors || offline || !hestiaReady}
            onClick={() => void syncFactors()}
          >
            {loadingFactors ? 'Sincronizzo…' : 'Aggiorna fattori'}
          </button>
        </div>
      </header>

      <div class={styles.vaultBody}>
        {!hestiaReady && (
          <div class={`${styles.diagBox} ${styles.diagBoxCaution}`}>
            <span class={styles.diagTitle}>Chiave anon Hestia non configurata</span>
            <p class={styles.diagText}>
              Senza <span class="mono">VITE_HESTIA_ANON_KEY</span> non è possibile leggere o
              iscrivere fattori TOTP dal browser.
            </p>
          </div>
        )}

        {vaultSuccess && (
          <div class={`${styles.banner} ${styles.bannerOk}`} role="status">
            <div class={styles.bannerText}>
              <span class={styles.bannerTitle}>Operazione completata</span>
              <span class={styles.bannerDetail}>{vaultSuccess}</span>
            </div>
          </div>
        )}

        {vaultError && (
          <div
            class={`${styles.diagBox} ${vaultError.isCors ? styles.diagBoxCaution : ''}`}
            role="alert"
          >
            <span class={styles.diagTitle}>{vaultError.title}</span>
            <p class={styles.diagText}>{vaultError.detail}</p>
          </div>
        )}

        {/* Elevazione rapida ad aal2 se già presente almeno un fattore verificato */}
        {!aal2 && verifiedFactors.length > 0 && (
          <div class={styles.inlineBox}>
            <div class={styles.rowBetween}>
              <div>
                <div class="label-tech">ELEVAZIONE SESSIONE AD AAL2</div>
                <p class={styles.textMuted}>
                  Le azioni di classe <span class="mono">critical</span> richiedono un codice TOTP
                  valido nella sessione corrente.
                </p>
              </div>
              {verifyTargetId !== verifiedFactors[0].id && (
                <button
                  type="button"
                  class={styles.btnAccentFloat}
                  onClick={() => {
                    setVerifyTargetId(verifiedFactors[0].id);
                    setVerifyCode('');
                    setVaultError(null);
                  }}
                >
                  Verifica codice 6 cifre
                </button>
              )}
            </div>
          </div>
        )}

        {/* Lista fattori */}
        {loadingFactors && factors.length === 0 ? (
          <div class={styles.emptyBox} aria-busy="true">
            <div class="label-tech">LETTURA FATTORI DA GOTRUE…</div>
            <div class={styles.skeletonBar} style={{ width: '72%' }} />
            <div class={styles.skeletonBar} style={{ width: '48%' }} />
          </div>
        ) : factors.length === 0 ? (
          <div class={styles.emptyBox}>
            <div class="label-tech">NESSUN FATTORE TOTP REGISTRATO</div>
            <p class={styles.textMuted}>
              Configura un’app di autenticazione (Aegis, 1Password, Google/Microsoft Authenticator)
              per abilitare il livello <span class="mono">aal2</span> sulle azioni critiche.
            </p>
          </div>
        ) : (
          <div class={styles.factorList}>
            {factors.map((f) => {
              const isVerified = f.status === 'verified';
              const isVerifyingThis = verifyTargetId === f.id;
              const isConfirmingRemove = confirmUnenrollId === f.id;
              const created = formatCreatedAt(f.created_at);

              return (
                <div key={f.id} class={styles.factorRow}>
                  <div class={styles.factorTop}>
                    <div>
                      <div class={styles.factorName}>
                        {f.friendly_name || 'Autenticatore TOTP'}
                      </div>
                      <div class={`${styles.factorMeta} mono`}>
                        {f.factor_type.toUpperCase()} · ID {formatShortId(f.id)}
                        {created ? ` · aggiunto il ${created}` : ''}
                      </div>
                    </div>

                    <span class={`${styles.pill} ${isVerified ? styles.pillOk : styles.pillCaution}`}>
                      <span class={styles.pillDot} />
                      {isVerified ? 'Verificato' : 'In attesa di verifica'}
                    </span>
                  </div>

                  <div class={styles.factorActions}>
                    {(!aal2 || !isVerified) && (
                      <button
                        type="button"
                        class={styles.btnSecondary}
                        disabled={offline || !hestiaReady}
                        onClick={() => {
                          setVerifyTargetId(isVerifyingThis ? null : f.id);
                          setVerifyCode('');
                          setConfirmUnenrollId(null);
                          setVaultError(null);
                        }}
                      >
                        {isVerifyingThis
                          ? 'Chiudi verifica'
                          : isVerified
                            ? 'Sali ad aal2 (6 cifre)'
                            : 'Completa verifica'}
                      </button>
                    )}

                    <button
                      type="button"
                      class={styles.btnDanger}
                      disabled={offline || !hestiaReady || unenrollingId === f.id}
                      onClick={() => {
                        setConfirmUnenrollId(isConfirmingRemove ? null : f.id);
                        setVerifyTargetId(null);
                      }}
                    >
                      Disiscrivi
                    </button>
                  </div>

                  {isVerifyingThis && (
                    <form
                      class={styles.inlineBox}
                      onSubmit={(e) => void handleVerifyFactor(e, f)}
                    >
                      <label class={styles.fieldLabel} for={`otp-${f.id}`}>
                        Codice 6 cifre per {f.friendly_name || 'TOTP'}
                      </label>
                      <input
                        id={`otp-${f.id}`}
                        class={styles.otpInput}
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder="000000"
                        value={verifyCode}
                        onInput={(e) =>
                          setVerifyCode(normalizeOtp((e.target as HTMLInputElement).value))
                        }
                        required
                      />
                      <div class={styles.factorActions}>
                        <button
                          type="submit"
                          class={styles.btnPrimary}
                          disabled={verifying || normalizeOtp(verifyCode).length !== 6}
                        >
                          {verifying ? 'Verifica…' : 'Conferma codice'}
                        </button>
                        <button
                          type="button"
                          class={styles.btnSecondary}
                          onClick={() => setVerifyTargetId(null)}
                        >
                          Annulla
                        </button>
                      </div>
                    </form>
                  )}

                  {isConfirmingRemove && (
                    <div class={styles.diagBox} role="region" aria-label="Conferma disiscrizione TOTP">
                      <span class={styles.diagTitle}>Conferma rimozione fattore TOTP</span>
                      <p class={styles.diagText}>
                        Rimuovendo questo fattore perderai la verifica a due fattori per le azioni{' '}
                        <span class="mono">critical</span> fino a nuova iscrizione.
                      </p>
                      <div class={styles.factorActions} style={{ marginTop: '6px' }}>
                        <button
                          type="button"
                          class={styles.btnDanger}
                          disabled={unenrollingId === f.id}
                          onClick={() => void handleConfirmUnenroll(f.id)}
                        >
                          {unenrollingId === f.id ? 'Rimozione…' : 'Conferma rimozione'}
                        </button>
                        <button
                          type="button"
                          class={styles.btnSecondary}
                          onClick={() => setConfirmUnenrollId(null)}
                        >
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Camera di iscrizione TOTP */}
        {!enrollData ? (
          <form class={styles.inlineBox} onSubmit={handleStartEnroll}>
            <div class="label-tech">ISCRIZIONE NUOVO FATTORE TOTP</div>
            <div class={styles.field}>
              <label class={styles.fieldLabel} for="totp-friendly-name">
                Etichetta dispositivo (opzionale)
              </label>
              <div class={styles.inputWrap}>
                <input
                  id="totp-friendly-name"
                  class={styles.input}
                  type="text"
                  maxLength={48}
                  placeholder="Es. Telefono Andrea"
                  value={enrollName}
                  onInput={(e) => setEnrollName((e.target as HTMLInputElement).value)}
                />
              </div>
            </div>
            <button
              type="submit"
              class={styles.btnPrimary}
              disabled={enrolling || offline || !hestiaReady}
            >
              {enrolling ? 'Generazione chiave…' : 'Configura nuovo TOTP (QR)'}
            </button>
          </form>
        ) : (
          <div class={styles.enrollChamber} aria-label="Configurazione QR TOTP">
            <div class={styles.rowBetween}>
              <div>
                <div class="label-tech">PASSO 1 · SCANSIONA QR O COPIA SEGRETO</div>
                <div class={styles.factorName}>Iscrizione TOTP in corso</div>
              </div>
              <button
                type="button"
                class={styles.btnSecondary}
                onClick={() => void handleCancelEnroll()}
              >
                Annulla iscrizione
              </button>
            </div>

            <div class={styles.qrStage}>
              {safeQrSrc ? (
                <div class={styles.qrFrame}>
                  <img
                    src={safeQrSrc}
                    alt="Codice QR per app di autenticazione TOTP"
                    class={styles.qrImage}
                    decoding="async"
                  />
                </div>
              ) : (
                <div class={styles.diagBox}>
                  <span class={styles.diagTitle}>QR non visualizzabile</span>
                  <p class={styles.diagText}>
                    Il formato QR restituito non ha superato il controllo di sicurezza. Usa il
                    segreto manuale qui accanto.
                  </p>
                </div>
              )}

              <div class={styles.secretPanel}>
                <div class={styles.field}>
                  <span class={styles.fieldLabel}>Segreto manuale Base32</span>
                  <code class={styles.secretCode}>{enrollData.totp.secret}</code>
                </div>

                <div class={styles.factorActions}>
                  <button
                    type="button"
                    class={styles.btnSecondary}
                    onClick={() => void handleCopy('secret', enrollData.totp.secret)}
                  >
                    {copiedKey === 'secret' ? 'Segreto copiato ✓' : 'Copia segreto'}
                  </button>
                  {enrollData.totp.uri && (
                    <button
                      type="button"
                      class={styles.btnSecondary}
                      onClick={() => void handleCopy('uri', enrollData.totp.uri)}
                    >
                      {copiedKey === 'uri' ? 'URI copiato ✓' : 'Copia URI otpauth'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <form class={styles.form} onSubmit={handleConfirmEnroll}>
              <div class="label-tech">PASSO 2 · CONFERMA CON CODICE A 6 CIFRE</div>
              <input
                id="totp-enroll-confirm-code"
                class={styles.otpInput}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={enrollCode}
                onInput={(e) => setEnrollCode(normalizeOtp((e.target as HTMLInputElement).value))}
                required
              />
              <button
                type="submit"
                class={styles.btnAccentFloat}
                disabled={confirmingEnroll || normalizeOtp(enrollCode).length !== 6}
              >
                {confirmingEnroll ? 'Verifica e attivazione…' : 'Conferma e attiva TOTP'}
              </button>
            </form>
          </div>
        )}
      </div>
    </section>
  );
}
