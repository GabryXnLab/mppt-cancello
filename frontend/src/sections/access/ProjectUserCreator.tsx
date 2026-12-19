import { useState } from 'preact/hooks';
import { isHestiaConfigured } from '@/core/api/hestia';
import type { Role } from '@/core/api/types';
import { authMode, hasAal2, hestiaUser, isHestiaSessionAdmin, refreshHestiaSession } from '@/core/auth/store';
import { browserOffline } from '@/core/pwa/store';
import { navigate } from '@/core/router';
import {
  APP_PUBLIC_URL,
  ROLE_META,
  ROLE_ORDER,
  buildHandoverMessage,
  copyToClipboard,
  describeHestiaError,
  isHestiaProjectAdmin,
  type CreatedUserHandover,
  type HestiaErrorFeedback,
} from './accessData';
import styles from './AccessSection.module.css';

interface ProjectUserCreatorProps {
  simMode: boolean;
  handover: CreatedUserHandover | null;
  onCreateUser: (payload: {
    email: string;
    role: Role;
    label: string | null;
  }) => Promise<void>;
  onRetryMemberAssign: () => Promise<void>;
  onMarkHandoverCopied: () => void;
  onCloseHandover: () => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ProjectUserCreator({
  simMode,
  handover,
  onCreateUser,
  onRetryMemberAssign,
  onMarkHandoverCopied,
  onCloseHandover,
}: ProjectUserCreatorProps) {
  const mode = authMode.value;
  const aal2 = hasAal2.value;
  const offline = browserOffline.value;
  const hestiaReady = isHestiaConfigured();

  const [email, setEmail] = useState('');
  const [label, setLabel] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HestiaErrorFeedback | null>(null);

  const [copyFeedback, setCopyFeedback] = useState<'password' | 'message' | null>(null);
  const [closeConfirmPending, setCloseConfirmPending] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const sessionUser = hestiaUser.value;
  // Hestia controlla `app_metadata.role = "admin"` nel JWT: senza, il pulsante fallirebbe sempre con `not_admin`.
  const notHestiaAdmin = mode === 'hestia' && !isHestiaSessionAdmin.value;
  // Ruolo dato dopo l'accesso: è già nell'utente ma non nel token, che lo riceve al prossimo rinnovo.
  const adminNotInToken = notHestiaAdmin && sessionUser !== null && isHestiaProjectAdmin(sessionUser);
  const [renewing, setRenewing] = useState(false);
  const canUseHestiaCreate =
    simMode || (mode === 'hestia' && hestiaReady && aal2 && !notHestiaAdmin);
  const selectedRoleInfo = ROLE_META[role];

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanLabel = label.trim();
    setError(null);

    if (!EMAIL_RE.test(cleanEmail)) {
      setError({
        title: 'Indirizzo email non valido',
        detail: 'Inserisci un indirizzo email valido per creare l’account Hestia (es. nome@dominio.it).',
        code: 'validation_failed',
        needsTotp: false,
        isNetwork: false,
      });
      return;
    }

    setBusy(true);
    setCloseConfirmPending(false);
    setCopyFeedback(null);
    setRetryError(null);
    try {
      await onCreateUser({
        email: cleanEmail,
        role,
        label: cleanLabel || null,
      });
      setEmail('');
      setLabel('');
      setRole('viewer');
    } catch (err) {
      setError(describeHestiaError(err, 'create'));
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (kind: 'password' | 'message') => {
    if (!handover) return;
    const text =
      kind === 'password'
        ? handover.temporaryPassword
        : buildHandoverMessage(handover.email, handover.temporaryPassword, handover.role);
    const ok = await copyToClipboard(text);
    if (ok) {
      onMarkHandoverCopied();
      setCloseConfirmPending(false);
      setCopyFeedback(kind);
      window.setTimeout(() => {
        setCopyFeedback((cur) => (cur === kind ? null : cur));
      }, 2200);
    }
  };

  const handleRequestClose = () => {
    if (!handover) return;
    if (handover.copied) {
      setCloseConfirmPending(false);
      onCloseHandover();
      return;
    }
    setCloseConfirmPending(true);
  };

  const handleRetryRole = async () => {
    setRetryBusy(true);
    setRetryError(null);
    try {
      await onRetryMemberAssign();
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : 'Assegnazione ruolo non riuscita.');
    } finally {
      setRetryBusy(false);
    }
  };

  return (
    <section class={styles.provisionBench} aria-labelledby="provision-user-heading">
      <header class={styles.provisionHead}>
        <div>
          <div class="label-tech">PROVISIONING · ACCOUNT HESTIA + RUOLO APP</div>
          <h2 id="provision-user-heading" class={styles.bankTitle}>
            Nuova persona sul cancello
          </h2>
        </div>
        <span
          class={`${styles.bankCounter} mono`}
          style={
            simMode
              ? { color: 'var(--energy-absorb)', borderColor: 'var(--energy-absorb)' }
              : canUseHestiaCreate
                ? { color: 'var(--energy-float)', borderColor: 'var(--energy-float)' }
                : { color: 'var(--risk-caution)', borderColor: 'var(--risk-caution)' }
          }
        >
          {simMode ? 'SIMULATO' : canUseHestiaCreate ? 'HESTIA AAL2' : 'BLOCCATO'}
        </span>
      </header>

      <div class={styles.provisionBody}>
        {/* Scheda di consegna credenziali one-shot */}
        {handover && (
          <div
            class={styles.handoverCard}
            role="region"
            aria-live="polite"
            aria-label="Scheda consegna password provvisoria one-shot"
          >
            <div class={styles.handoverBar} aria-hidden="true" />
            <div class={styles.handoverInner}>
              <div class={styles.revealHeader}>
                <div class={styles.revealAlertTag}>
                  <span class={styles.revealPulse} aria-hidden="true" />
                  <span class="mono">CONSEGNA ONE-SHOT · MOSTRATA UNA SOLA VOLTA</span>
                </div>
                <span
                  class={styles.rolePill}
                  style={{
                    color: ROLE_META[handover.role].colorVar,
                    borderColor: ROLE_META[handover.role].colorVar,
                    backgroundColor: ROLE_META[handover.role].dimVar,
                  }}
                >
                  {ROLE_META[handover.role].label.toUpperCase()}
                </span>
              </div>

              <div class={styles.handoverSummaryGrid}>
                <div class={styles.handoverCell}>
                  <span class="label-tech">ACCOUNT CREATO</span>
                  <span class={`${styles.handoverVal} mono`}>{handover.email}</span>
                  {handover.label && handover.label !== handover.email && (
                    <span class={styles.handoverSub}>{handover.label}</span>
                  )}
                </div>
                <div class={styles.handoverCell}>
                  <span class="label-tech">INDIRIZZO APP</span>
                  <span class={`${styles.handoverVal} mono`}>{APP_PUBLIC_URL}</span>
                  <span class={styles.handoverSub}>Da consegnare insieme alla password</span>
                </div>
              </div>

              {handover.memberError && (
                <div class={styles.confirmStrip} role="alert">
                  <div class={styles.confirmText}>
                    <strong>Account Hestia creato, ma ruolo app non assegnato:</strong>{' '}
                    {handover.memberError}. L’utente potrà accedere ma vedrà «nessun ruolo» finché
                    non completi l’assegnazione su <span class="mono">mpptd</span>.
                  </div>
                  {retryError && <div class={styles.inlineError}>{retryError}</div>}
                  <div class={styles.confirmActions}>
                    <button
                      type="button"
                      class={styles.btnPrimary}
                      disabled={retryBusy}
                      onClick={() => void handleRetryRole()}
                    >
                      {retryBusy
                        ? 'Assegnazione in corso…'
                        : `Riprova assegnazione ruolo (${ROLE_META[handover.role].label})`}
                    </button>
                  </div>
                </div>
              )}

              {!handover.memberError && handover.roleAssignedAfterRetry && (
                <div class={styles.inlineSuccess} role="status">
                  Ruolo <strong>{ROLE_META[handover.role].label}</strong> assegnato correttamente su{' '}
                  <span class="mono">mpptd</span>.
                </div>
              )}

              <div class={styles.handoverPwdBlock}>
                <div class={styles.handoverPwdHead}>
                  <span class="label-tech">PASSWORD PROVVISORIA (NON RECUPERABILE)</span>
                  <span class="label-tech tnum">{handover.temporaryPassword.length} CARATTERI</span>
                </div>
                <div class={styles.secretSlot}>
                  <code class={`${styles.handoverPwdCode} mono`}>{handover.temporaryPassword}</code>
                </div>
              </div>

              <p class={styles.revealWarning}>
                <strong>Consegna questa password provvisoria alla persona</strong> insieme
                all’indirizzo <span class="mono">{APP_PUBLIC_URL}</span>. Non verrà mai più mostrata
                dopo la chiusura; al primo accesso l’app chiederà subito di scegliere una password
                personale.
              </p>

              <div class={styles.revealActions}>
                <button
                  type="button"
                  class={styles.btnRevealCopy}
                  onClick={() => void handleCopy('password')}
                >
                  {copyFeedback === 'password'
                    ? 'Password copiata ✓'
                    : handover.copied
                      ? 'Copia di nuovo password'
                      : 'Copia password'}
                </button>

                <button
                  type="button"
                  class={styles.btnSecondary}
                  onClick={() => void handleCopy('message')}
                >
                  {copyFeedback === 'message'
                    ? 'Messaggio copiato ✓'
                    : 'Copia messaggio con indirizzo'}
                </button>

                {!closeConfirmPending && (
                  <button type="button" class={styles.btnGhost} onClick={handleRequestClose}>
                    {handover.copied ? 'Ho consegnato · Chiudi' : 'Chiudi'}
                  </button>
                )}
              </div>

              {closeConfirmPending && (
                <div class={styles.confirmStrip} role="alert">
                  <div class={styles.confirmText}>
                    Non risulta ancora nessuna copia della password provvisoria. Dopo la chiusura
                    non sarà più visibile da nessuna parte.
                  </div>
                  <div class={styles.confirmActions}>
                    <button
                      type="button"
                      class={styles.btnDangerOutline}
                      onClick={() => {
                        setCloseConfirmPending(false);
                        onCloseHandover();
                      }}
                    >
                      Chiudi senza copiare
                    </button>
                    <button
                      type="button"
                      class={styles.btnSecondary}
                      onClick={() => setCloseConfirmPending(false)}
                    >
                      Torna a copiare
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Blocchi esplicativi fuori da Hestia / senza aal2 / senza chiave anon */}
        {!simMode && mode !== 'hestia' ? (
          <div class={styles.hestiaGateBox} role="note">
            <div class="label-tech">
              {mode === 'token' ? 'SESSIONE CON TOKEN MACCHINA' : 'MODALITÀ DEMO NON SIMULATA'}
            </div>
            <p class={styles.emptyText}>
              La creazione di nuovi utenti Hestia è disponibile solo quando accedi con un{' '}
              <strong>account Hestia amministratore</strong>.{' '}
              {mode === 'token'
                ? 'I token macchina autenticano solo verso mpptd e non hanno accesso alle API di Hestia.'
                : 'La sessione corrente non è autenticata su Hestia.'}
            </p>
            <div class={styles.formSubmitRow}>
              <button
                type="button"
                class={styles.btnSecondary}
                onClick={() => navigate('/accesso')}
              >
                Accedi con account Hestia
              </button>
            </div>
          </div>
        ) : !simMode && !hestiaReady ? (
          <div class={styles.hestiaGateBox} role="note">
            <div class="label-tech">CHIAVE ANON HESTIA NON CONFIGURATA</div>
            <p class={styles.emptyText}>
              Questa build non include <span class="mono">VITE_HESTIA_ANON_KEY</span>: impossibile
              contattare <span class="mono">cancello.hestia.metisnet.dev</span> per creare utenti.
            </p>
          </div>
        ) : !simMode && notHestiaAdmin ? (
          <div class={`${styles.hestiaGateBox} ${styles.hestiaGateCaution}`} role="note">
            <div class="label-tech">ACCOUNT NON ADMIN DEL PROGETTO SU HESTIA</div>
            {adminNotInToken ? (
              <>
                <p class={styles.emptyText}>
                  Hestia ti ha dato il privilegio admin del progetto dopo questo accesso: la sessione
                  non lo contiene ancora (<span class="mono">app_metadata.role</span> nel token).
                  Aggiorna la sessione per usarlo.
                </p>
                <div class={styles.formSubmitRow}>
                  <button
                    type="button"
                    class={styles.btnSecondary}
                    disabled={renewing || offline}
                    onClick={async () => {
                      setRenewing(true);
                      await refreshHestiaSession();
                      setRenewing(false);
                    }}
                  >
                    {renewing ? 'Aggiornamento…' : 'Aggiorna sessione'}
                  </button>
                </div>
              </>
            ) : (
              <p class={styles.emptyText}>
                Il tuo ruolo admin vale su <span class="mono">mpptd</span>, ma per creare account serve
                anche il privilegio admin del progetto su Hestia (
                <span class="mono">app_metadata.role = admin</span>), che si assegna da Hestia.
              </p>
            )}
          </div>
        ) : !simMode && !aal2 ? (
          <div class={`${styles.hestiaGateBox} ${styles.hestiaGateCaution}`} role="note">
            <div class="label-tech">VERIFICA TOTP (AAL2) RICHIESTA</div>
            <p class={styles.emptyText}>
              La tua sessione Hestia è al livello <span class="mono">aal1</span>. Per creare nuovi
              utenti del progetto o gestire gli account Hestia conferma il codice TOTP nella sezione
              Accesso.
            </p>
            <div class={styles.formSubmitRow}>
              <button
                type="button"
                class={styles.btnPrimary}
                onClick={() => navigate('/accesso')}
              >
                Verifica TOTP in Accesso
              </button>
            </div>
          </div>
        ) : (
          <form class={styles.provisionForm} onSubmit={handleSubmit} noValidate>
            <p class={styles.provisionLead}>
              Crea l’account Hestia del progetto <span class="mono">cancello</span> e assegna subito
              il ruolo nell’app. La password provvisoria viene generata nel browser e mostrata una
              sola volta.
            </p>

            <div class={styles.formRowTwo}>
              <div class={styles.field}>
                <label for="new-user-email" class={styles.fieldLabel}>
                  Email nuovo utente *
                </label>
                <input
                  id="new-user-email"
                  type="email"
                  inputMode="email"
                  class={`${styles.input} mono`}
                  placeholder="mario@example.com"
                  value={email}
                  onInput={(e) => {
                    setEmail((e.target as HTMLInputElement).value);
                    if (error) setError(null);
                  }}
                  disabled={busy || offline}
                  autocomplete="off"
                  spellcheck={false}
                  required
                />
              </div>

              <div class={styles.field}>
                <label for="new-user-label" class={styles.fieldLabel}>
                  Etichetta leggibile (opzionale)
                </label>
                <input
                  id="new-user-label"
                  type="text"
                  class={styles.input}
                  placeholder="es. Mario · Manutenzione"
                  value={label}
                  onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
                  disabled={busy || offline}
                  autocomplete="off"
                />
              </div>
            </div>

            <div class={styles.field}>
              <span class={styles.fieldLabel}>Ruolo iniziale nell’app</span>
              <div class={styles.segmentedBar} role="radiogroup" aria-label="Ruolo nuovo utente">
                {ROLE_ORDER.map((r) => {
                  const info = ROLE_META[r];
                  const active = role === r;
                  return (
                    <button
                      key={r}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      class={`${styles.segOption} ${active ? styles.segOptionActive : ''}`}
                      style={
                        active
                          ? {
                              color: info.colorVar,
                              borderColor: info.colorVar,
                              backgroundColor: info.dimVar,
                            }
                          : undefined
                      }
                      onClick={() => setRole(r)}
                      disabled={busy || offline}
                    >
                      {info.label}
                    </button>
                  );
                })}
              </div>
              <div class={styles.fieldHint}>{selectedRoleInfo.scope}</div>
            </div>

            {offline && (
              <div class={styles.inlineError} role="alert">
                Dispositivo offline: serve la connessione di rete per creare un account su Hestia.
              </div>
            )}

            {error && (
              <div class={styles.richError} role="alert">
                <div class={styles.richErrorHead}>
                  <span class={styles.richErrorTitle}>{error.title}</span>
                  {error.code && <span class={`${styles.tagBadge} mono`}>{error.code}</span>}
                </div>
                <p class={styles.richErrorDetail}>{error.detail}</p>
                {error.needsTotp && (
                  <div class={styles.formSubmitRow}>
                    <button
                      type="button"
                      class={styles.btnSecondary}
                      onClick={() => navigate('/accesso')}
                    >
                      Vai a Accesso per verificare TOTP
                    </button>
                  </div>
                )}
              </div>
            )}

            <div class={styles.formSubmitRow}>
              <button
                type="submit"
                class={styles.btnPrimary}
                disabled={busy || offline}
              >
                {busy ? 'Creazione su Hestia…' : 'Crea utente e genera password provvisoria'}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
