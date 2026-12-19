import { useEffect, useState } from 'preact/hooks';
import { ApiError, applyPlan, planSite } from '@/core/api/client';
import type { Schemas, SiteSettings } from '@/core/api/types';
import {
  authMode,
  currentRole,
  hasAal2,
  hasRequiredRole,
  hestiaFactors,
  isRecentAuth,
  loginWithHestia,
  upgradeToAal2,
} from '@/core/auth/store';
import { fmtDuration, riskColorVar, riskLabel } from '@/core/format';
import { nowSec, refreshState } from '@/core/state/store';
import type { SiteApiPayload } from './siteData';
import styles from './SiteSection.module.css';

interface SitePlanModalProps {
  open: boolean;
  patch: Partial<SiteApiPayload> | null;
  plan: Schemas['Plan'] | null;
  loadingPlan: boolean;
  planError: { status?: number; code?: string | null; title: string; detail: string } | null;
  onPlanUpdated: (nextPlan: Schemas['Plan']) => void;
  onPlanFailed: (err: { status?: number; code?: string | null; title: string; detail: string }) => void;
  onApplied: () => void;
  onClose: () => void;
}

function formatPlanVal(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function outcomeMeta(state: string): { label: string; tone: string } {
  switch (state) {
    case 'applied':
      return { label: 'Applicato e verificato', tone: 'var(--energy-float)' };
    case 'unverified':
      return { label: 'Non verificato', tone: 'var(--risk-caution)' };
    case 'rejected':
      return { label: 'Rifiutato dalle guardie', tone: 'var(--risk-danger)' };
    case 'failed':
      return { label: 'Fallito', tone: 'var(--risk-critical)' };
    default:
      return { label: state, tone: 'var(--ink-secondary)' };
  }
}

export function SitePlanModal({
  open,
  patch,
  plan,
  loadingPlan,
  planError,
  onPlanUpdated,
  onPlanFailed,
  onApplied,
  onClose,
}: SitePlanModalProps) {
  const [confirmChecked, setConfirmChecked] = useState<boolean>(false);
  const [phraseInput, setPhraseInput] = useState<string>('');
  const [applying, setApplying] = useState<boolean>(false);
  const [applied, setApplied] = useState<Schemas['Applied'] | null>(null);
  const [applyErr, setApplyErr] = useState<{
    status?: number;
    code?: string | null;
    title: string;
    detail: string;
  } | null>(null);

  const [reauthOpen, setReauthOpen] = useState<boolean>(false);
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [totpCode, setTotpCode] = useState<string>('');
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [replanning, setReplanning] = useState<boolean>(false);

  useEffect(() => {
    if (!open) return;
    setConfirmChecked(false);
    setPhraseInput('');
    setApplied(null);
    setApplyErr(null);
    setReauthOpen(false);
    setPassword('');
    setTotpCode('');
  }, [open, plan?.id]);

  if (!open) return null;

  const activeErr = applyErr ?? planError;
  const remaining = plan ? Math.max(0, plan.expires - nowSec.value) : 0;
  const expired = plan ? remaining <= 0 : false;
  const riskClass = plan?.class || 'critical';
  const accent = riskColorVar(riskClass);

  const gateCheck = (): { ok: boolean; reason?: string } => {
    if (!plan) return { ok: false };
    if (expired) {
      return { ok: false, reason: 'Il piano è scaduto (60 s). Ripianifica prima di applicare.' };
    }
    if (!hasRequiredRole(plan.requires.role)) {
      return { ok: false, reason: `Richiede ruolo ${plan.requires.role}.` };
    }
    if (plan.requires.recent && authMode.value === 'hestia' && !isRecentAuth.value) {
      return { ok: false, reason: 'Serve un accesso recente (≤ 5 min).' };
    }
    if (plan.requires.aal2 && authMode.value === 'hestia' && !hasAal2.value) {
      return { ok: false, reason: 'Serve verifica MFA TOTP (aal2).' };
    }
    if (plan.requires.confirm && !confirmChecked) {
      return { ok: false, reason: 'Attiva la conferma esplicita.' };
    }
    if (plan.requires.phrase) {
      const expected = (plan.phrase || '').trim();
      if (phraseInput.trim() !== expected) {
        return { ok: false, reason: 'Trascrivi esattamente la frase richiesta.' };
      }
    }
    return { ok: true };
  };

  const gate = gateCheck();

  const handleReplan = async () => {
    if (!patch || replanning) return;
    setReplanning(true);
    setApplyErr(null);
    setApplied(null);
    setConfirmChecked(false);
    setPhraseInput('');
    try {
      const next = await planSite(patch as Partial<SiteSettings>);
      onPlanUpdated(next);
    } catch (err) {
      if (err instanceof ApiError) {
        onPlanFailed({
          status: err.status,
          code: err.code,
          title: err.title,
          detail: err.detail,
        });
      } else {
        onPlanFailed({
          title: 'Ripianificazione non riuscita',
          detail: err instanceof Error ? err.message : 'Richiesta fallita',
        });
      }
    } finally {
      setReplanning(false);
    }
  };

  const handleApply = async () => {
    if (!plan || !gate.ok || applying) return;
    setApplying(true);
    setApplyErr(null);
    try {
      const body: Schemas['ApplyBody'] = {
        confirm: true,
        phrase: plan.requires.phrase ? phraseInput.trim() : undefined,
      };
      const res = await applyPlan(plan.id, body);
      if ('timed' in res && Array.isArray(res.steps)) {
        setApplied(res);
        void refreshState();
        if (res.state === 'applied') {
          onApplied();
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setApplyErr({
          status: err.status,
          code: err.code,
          title: err.title,
          detail: err.detail,
        });
      } else {
        setApplyErr({
          title: 'Applicazione non riuscita',
          detail: err instanceof Error ? err.message : 'Errore imprevisto',
        });
      }
    } finally {
      setApplying(false);
    }
  };

  const handleReauth = async (e: Event) => {
    e.preventDefault();
    setAuthBusy(true);
    await loginWithHestia(email, password);
    setPassword('');
    setReauthOpen(false);
    setAuthBusy(false);
  };

  const handleTotp = async (e: Event) => {
    e.preventDefault();
    const factor =
      hestiaFactors.value.find((f) => f.status === 'verified') ?? hestiaFactors.value[0];
    if (!factor) return;
    setAuthBusy(true);
    await upgradeToAal2(factor.id, totpCode);
    setTotpCode('');
    setAuthBusy(false);
  };

  return (
    <div class={styles.modalBackdrop} role="dialog" aria-modal="true" aria-label="Piano impostazioni sito">
      <div class={styles.modalSheet} style={{ '--modal-accent': accent } as Record<string, string>}>
        <header class={styles.modalHeader}>
          <div>
            <div class={styles.modalKickerRow}>
              <span class={styles.riskTag} style={{ color: accent, borderColor: accent }}>
                {riskLabel(riskClass)}
              </span>
              {plan && !applied && (
                <span class={`${styles.timerTag} tnum ${remaining <= 15 ? styles.timerLow : ''}`}>
                  {expired ? 'SCADUTO' : `SCADE IN ${remaining}s`}
                </span>
              )}
            </div>
            <h2 class={styles.modalTitle}>Modifica configurazione di sito</h2>
            <p class={styles.modalSubtitle}>
              Richiede ruolo Amministratore, accesso recente ≤ 5 min e verifica MFA (aal2).
            </p>
          </div>
          <button
            type="button"
            class={styles.modalClose}
            onClick={onClose}
            aria-label="Chiudi piano sito"
          >
            ✕
          </button>
        </header>

        {(loadingPlan || replanning) && (
          <div class={styles.modalStateBox}>
            <span class="label-tech">CALCOLO DEL PIANO DI SITO IN CORSO…</span>
          </div>
        )}

        {!loadingPlan && !replanning && applied && (
          <div class={styles.modalBody}>
            {(() => {
              const badge = outcomeMeta(applied.state);
              return (
                <div class={styles.outcomeBox} style={{ borderColor: badge.tone }}>
                  <span class={styles.riskTag} style={{ color: badge.tone, borderColor: badge.tone }}>
                    {badge.label}
                  </span>
                  {applied.state !== 'applied' && (
                    <p class={styles.modalSubtitle}>
                      L’esito non è <code>applied</code>: verifica lo stato effettivo prima di riprovare.
                    </p>
                  )}
                </div>
              );
            })()}
            <div class={styles.modalSteps}>
              {applied.steps.map((st, idx) => {
                const badge = outcomeMeta(st.state);
                return (
                  <div key={idx} class={styles.modalStepRow}>
                    <div class={styles.modalStepHead}>
                      <span class="mono">{st.key || `Passo ${idx + 1}`}</span>
                      <span style={{ color: badge.tone }}>{badge.label}</span>
                    </div>
                    {st.detail && <p class={styles.modalSubtitle}>{st.detail}</p>}
                  </div>
                );
              })}
            </div>
            <footer class={styles.modalActions}>
              <button type="button" class={styles.primaryBtn} onClick={onClose}>
                Chiudi
              </button>
            </footer>
          </div>
        )}

        {!loadingPlan && !replanning && !applied && plan && (
          <div class={styles.modalBody}>
            {plan.warnings.length > 0 && (
              <div class={styles.modalWarnings}>
                {plan.warnings.map((w, i) => (
                  <p key={i}>▲ {w}</p>
                ))}
              </div>
            )}

            <div class={styles.modalSteps}>
              <div class="label-tech">VARIAZIONI PROPOSTE ({plan.steps.length})</div>
              {plan.steps.map((s, idx) => (
                <div key={idx} class={styles.modalStepRow}>
                  <div class={styles.modalStepHead}>
                    <span class="mono">{s.key}</span>
                    <span style={{ color: riskColorVar(s.class) }}>{riskLabel(s.class)}</span>
                  </div>
                  <div class={`${styles.diffLine} tnum`}>
                    <span class={styles.beforeVal}>{formatPlanVal(s.before)}</span>
                    <span>→</span>
                    <span class={styles.afterVal}>{formatPlanVal(s.after)}</span>
                    {s.duration_s != null && (
                      <span class={styles.durationChip}>({fmtDuration(s.duration_s)})</span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div class={styles.reqBox}>
              <div class="label-tech">REQUISITI DI CONFERMA</div>
              <div class={styles.reqList}>
                <span class={hasRequiredRole(plan.requires.role) ? styles.reqOk : styles.reqFail}>
                  Ruolo richiesto: {plan.requires.role} (tu: {currentRole.value || 'nessuno'})
                </span>
                {plan.requires.recent && authMode.value === 'hestia' && (
                  <span class={isRecentAuth.value ? styles.reqOk : styles.reqFail}>
                    Accesso recente ≤ 5 min {isRecentAuth.value ? '✓' : '— richiesto'}
                  </span>
                )}
                {plan.requires.aal2 && authMode.value === 'hestia' && (
                  <span class={hasAal2.value ? styles.reqOk : styles.reqFail}>
                    Verifica TOTP (aal2) {hasAal2.value ? '✓' : '— richiesta'}
                  </span>
                )}
              </div>

              {plan.requires.recent && authMode.value === 'hestia' && !isRecentAuth.value && (
                <div class={styles.inlineAuth}>
                  {!reauthOpen ? (
                    <button
                      type="button"
                      class={styles.secondaryBtn}
                      onClick={() => setReauthOpen(true)}
                    >
                      Riautenticati con Hestia
                    </button>
                  ) : (
                    <form onSubmit={handleReauth} class={styles.inlineAuthForm}>
                      <input
                        type="email"
                        placeholder="Email"
                        value={email}
                        onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)}
                        required
                      />
                      <input
                        type="password"
                        placeholder="Password"
                        value={password}
                        onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
                        required
                      />
                      <button type="submit" class={styles.secondaryBtn} disabled={authBusy}>
                        Verifica identità
                      </button>
                    </form>
                  )}
                </div>
              )}

              {plan.requires.aal2 &&
                authMode.value === 'hestia' &&
                !hasAal2.value &&
                hestiaFactors.value.length > 0 && (
                  <form onSubmit={handleTotp} class={styles.inlineAuthForm}>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      placeholder="Codice TOTP 6 cifre"
                      value={totpCode}
                      onInput={(e) => setTotpCode((e.currentTarget as HTMLInputElement).value)}
                      required
                    />
                    <button type="submit" class={styles.secondaryBtn} disabled={authBusy}>
                      Conferma TOTP
                    </button>
                  </form>
                )}

              {plan.requires.confirm && (
                <label class={styles.confirmCheck}>
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked((e.currentTarget as HTMLInputElement).checked)}
                  />
                  <span>Confermo di voler modificare le guardie di sicurezza del sito</span>
                </label>
              )}

              {plan.requires.phrase && plan.phrase && (
                <div class={styles.phraseGroup}>
                  <div class="label-tech">DIGITA LA FRASE ESATTA PER SBLOCCARE</div>
                  <code class={`${styles.phraseExpected} mono`}>{plan.phrase}</code>
                  <input
                    type="text"
                    class={`${styles.phraseInput} mono`}
                    placeholder="Scrivi qui la frase…"
                    value={phraseInput}
                    onInput={(e) => setPhraseInput((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
              )}
            </div>

            {activeErr && (
              <div class={styles.modalErrorBox} role="alert">
                <strong>
                  {activeErr.title} {activeErr.code ? `(${activeErr.code})` : ''}
                </strong>
                <p>{activeErr.detail}</p>
              </div>
            )}

            <footer class={styles.modalActions}>
              <button type="button" class={styles.secondaryBtn} onClick={onClose}>
                Annulla
              </button>
              {expired || activeErr?.code === 'expired' || activeErr?.code === 'settings_changed' ? (
                <button type="button" class={styles.primaryBtn} onClick={() => void handleReplan()}>
                  Ripianifica
                </button>
              ) : (
                <button
                  type="button"
                  class={styles.primaryBtn}
                  disabled={!gate.ok || applying}
                  onClick={() => void handleApply()}
                >
                  {applying ? 'Applicazione in corso…' : 'Applica impostazioni sito'}
                </button>
              )}
            </footer>
          </div>
        )}

        {!loadingPlan && !replanning && !applied && !plan && activeErr && (
          <div class={styles.modalBody}>
            <div class={styles.modalErrorBox} role="alert">
              <strong>
                {activeErr.title} {activeErr.code ? `(${activeErr.code})` : ''}
              </strong>
              <p>{activeErr.detail}</p>
            </div>
            <footer class={styles.modalActions}>
              <button type="button" class={styles.secondaryBtn} onClick={onClose}>
                Chiudi
              </button>
              {patch && (
                <button type="button" class={styles.primaryBtn} onClick={() => void handleReplan()}>
                  Riprova piano
                </button>
              )}
            </footer>
          </div>
        )}
      </div>
    </div>
  );
}
