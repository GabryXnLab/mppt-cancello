import { useState } from 'preact/hooks';
import { fmtDuration, riskColorVar, riskLabel } from '../format';
import { authMode, currentRole, hasAal2, hasRequiredRole, hestiaFactors, isRecentAuth } from '../auth/store';
import {
  appliedMacroInfo,
  appliedResult,
  canSubmitPlan,
  closePlanSheet,
  confirmChecked,
  confirmPhraseInput,
  currentContext,
  currentPlan,
  currentSource,
  inlineReauthHestia,
  inlineVerifyTotp,
  isPlanExpired,
  liveMacroSteps,
  macroFinalState,
  planError,
  planLifecycle,
  planRemainingSeconds,
  refreshSettingsAndReplan,
  replanCurrent,
  submitCurrentPlan,
} from './engine';
import styles from './PlanSheet.module.css';

function outcomeBadge(state: string): { label: string; tone: string } {
  switch (state) {
    case 'applied':
      return { label: 'Applicato e verificato', tone: 'var(--energy-float)' };
    case 'unverified':
      return { label: 'Non verificato', tone: 'var(--risk-caution)' };
    case 'rejected':
      return { label: 'Rifiutato', tone: 'var(--risk-danger)' };
    case 'failed':
      return { label: 'Fallito', tone: 'var(--risk-critical)' };
    default:
      return { label: state, tone: 'var(--ink-secondary)' };
  }
}

function formatAnyVal(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export function PlanSheet() {
  const life = planLifecycle.value;
  if (life === 'idle') return null;

  const plan = currentPlan.value;
  const ctx = currentContext.value;
  const err = planError.value;
  const remaining = planRemainingSeconds.value;
  const expired = isPlanExpired.value;
  const riskClass = plan?.class || 'caution';
  const accent = riskColorVar(riskClass);

  const [reauthOpen, setReauthOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);

  const isCritical = riskClass === 'critical';
  const isDanger = riskClass === 'danger';

  const handleReauth = async (e: Event) => {
    e.preventDefault();
    setReauthBusy(true);
    await inlineReauthHestia(email, password);
    setReauthBusy(false);
    setPassword('');
    setReauthOpen(false);
  };

  const handleTotp = async (e: Event) => {
    e.preventDefault();
    setReauthBusy(true);
    await inlineVerifyTotp(totpCode);
    setReauthBusy(false);
    setTotpCode('');
  };

  const gate = plan ? canSubmitPlan(plan) : { ok: false };

  return (
    <div class={styles.backdrop} role="dialog" aria-modal="true" aria-label="Piano d'azione">
      <div
        class={`${styles.sheet} ${isCritical ? styles.critical : isDanger ? styles.danger : ''}`}
        style={{ '--plan-accent': accent } as Record<string, string>}
      >
        <header class={styles.header}>
          <div>
            <div class={styles.kickerRow}>
              <span class={styles.riskTag} style={{ color: accent, borderColor: accent }}>
                {riskLabel(riskClass)}
              </span>
              {plan && life === 'reviewing' && (
                <span class={`${styles.timer} tnum ${remaining <= 15 ? styles.timerLow : ''}`}>
                  {expired ? 'SCADUTO' : `SCADE IN ${remaining}s`}
                </span>
              )}
            </div>
            <h2 class={styles.title}>{ctx.title || 'Piano di modifica'}</h2>
            {ctx.subtitle && <p class={styles.subtitle}>{ctx.subtitle}</p>}
          </div>
          <button
            type="button"
            class={styles.closeBtn}
            onClick={closePlanSheet}
            aria-label="Chiudi piano"
          >
            ✕
          </button>
        </header>

        {life === 'planning' && (
          <div class={styles.stateBox}>
            <span class="label-tech">CALCOLO DEL PIANO IN CORSO…</span>
          </div>
        )}

        {plan && (life === 'reviewing' || life === 'applying') && (
          <div class={styles.body}>
            {plan.warnings.length > 0 && (
              <div class={styles.warnings}>
                {plan.warnings.map((w, i) => (
                  <p key={i} class={styles.warningLine}>
                    ▲ {w}
                  </p>
                ))}
              </div>
            )}

            <div class={styles.stepsList}>
              <div class="label-tech">PASSI DEL PIANO ({plan.steps.length})</div>
              {plan.steps.map((s, idx) => (
                <div key={idx} class={styles.stepRow}>
                  <div class={styles.stepHead}>
                    <span class={styles.stepKey}>{s.key}</span>
                    <span class={styles.stepClass} style={{ color: riskColorVar(s.class) }}>
                      {riskLabel(s.class)}
                    </span>
                  </div>
                  <div class={`${styles.diffRow} tnum`}>
                    <span class={styles.beforeVal}>{formatAnyVal(s.before)}</span>
                    <span class={styles.arrow}>→</span>
                    <span class={styles.afterVal}>{formatAnyVal(s.after)}</span>
                    {s.duration_s != null && (
                      <span class={styles.durationTag}>per {fmtDuration(s.duration_s)}</span>
                    )}
                  </div>
                  <div class={`${styles.frameHex} mono`}>FRAME {s.frame}</div>
                </div>
              ))}
            </div>

            <div class={styles.requirements}>
              <div class="label-tech">REQUISITI DI SICUREZZA</div>
              <div class={styles.reqGrid}>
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
                <div class={styles.inlineAuthBox}>
                  {!reauthOpen ? (
                    <button
                      type="button"
                      class={styles.secondaryBtn}
                      onClick={() => setReauthOpen(true)}
                    >
                      Riautenticati con Hestia
                    </button>
                  ) : (
                    <form onSubmit={handleReauth} class={styles.inlineForm}>
                      <input
                        type="email"
                        placeholder="Email"
                        value={email}
                        onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                        required
                      />
                      <input
                        type="password"
                        placeholder="Password"
                        value={password}
                        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                        required
                      />
                      <button type="submit" class={styles.secondaryBtn} disabled={reauthBusy}>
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
                  <form onSubmit={handleTotp} class={styles.inlineForm}>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      placeholder="Codice TOTP 6 cifre"
                      value={totpCode}
                      onInput={(e) => setTotpCode((e.target as HTMLInputElement).value)}
                      required
                    />
                    <button type="submit" class={styles.secondaryBtn} disabled={reauthBusy}>
                      Conferma TOTP
                    </button>
                  </form>
                )}

              {plan.requires.confirm && (
                <label class={styles.confirmLabel}>
                  <input
                    type="checkbox"
                    checked={confirmChecked.value}
                    onChange={(e) => {
                      confirmChecked.value = (e.target as HTMLInputElement).checked;
                    }}
                  />
                  <span>Confermo di voler inviare questo comando al regolatore MPPT</span>
                </label>
              )}

              {plan.requires.phrase && plan.phrase && (
                <div class={styles.phraseBox}>
                  <div class="label-tech">DIGITA LA FRASE ESATTA PER SBLOCCARE</div>
                  <code class={`${styles.phraseExpected} mono`}>{plan.phrase}</code>
                  <input
                    type="text"
                    class={`${styles.phraseInput} mono`}
                    placeholder="Scrivi qui la frase…"
                    value={confirmPhraseInput.value}
                    onInput={(e) => {
                      confirmPhraseInput.value = (e.target as HTMLInputElement).value;
                    }}
                  />
                </div>
              )}
            </div>

            {err && (
              <div class={styles.errorBox}>
                <strong>{err.title}</strong>
                <p>{err.detail}</p>
              </div>
            )}

            <footer class={styles.actions}>
              <button type="button" class={styles.secondaryBtn} onClick={closePlanSheet}>
                Annulla
              </button>
              {expired ? (
                <button type="button" class={styles.primaryBtn} onClick={() => void replanCurrent()}>
                  Ripianifica
                </button>
              ) : (
                <button
                  type="button"
                  class={styles.primaryBtn}
                  disabled={!gate.ok || life === 'applying'}
                  onClick={() => void submitCurrentPlan()}
                >
                  {life === 'applying' ? 'Invio al regolatore…' : 'Applica piano'}
                </button>
              )}
            </footer>
          </div>
        )}

        {life === 'background_macro' && appliedMacroInfo.value && (
          <div class={styles.body}>
            <div class={styles.stateBox}>
              <span class="label-tech">
                MACRO IN ESECUZIONE ({appliedMacroInfo.value.steps} PASSI)
              </span>
              <p class={styles.subtitle}>
                Stato corrente: <strong>{macroFinalState.value || 'avviata'}</strong>
              </p>
            </div>
            <div class={styles.stepsList}>
              {liveMacroSteps.value.map((st, i) => {
                const badge = outcomeBadge(st.state);
                return (
                  <div key={i} class={styles.stepRow}>
                    <div class={styles.stepHead}>
                      <span class={styles.stepKey}>
                        Passo {st.step} {st.key ? `· ${st.key}` : ''}
                      </span>
                      <span style={{ color: badge.tone }}>{badge.label}</span>
                    </div>
                    {st.detail && <p class={styles.subtitle}>{st.detail}</p>}
                  </div>
                );
              })}
            </div>
            <footer class={styles.actions}>
              <button type="button" class={styles.primaryBtn} onClick={closePlanSheet}>
                Chiudi
              </button>
            </footer>
          </div>
        )}

        {life === 'result' && appliedResult.value && (
          <div class={styles.body}>
            {(() => {
              const badge = outcomeBadge(appliedResult.value.state);
              return (
                <div class={styles.resultBanner} style={{ borderColor: badge.tone }}>
                  <span class={styles.riskTag} style={{ color: badge.tone, borderColor: badge.tone }}>
                    {badge.label}
                  </span>
                  {appliedResult.value.state === 'unverified' && (
                    <p class={styles.subtitle}>
                      Il regolatore ha risposto al frame, ma la rilettura successiva non coincide con il
                      valore richiesto. Controlla i valori reali prima di riprovare.
                    </p>
                  )}
                </div>
              );
            })()}
            <div class={styles.stepsList}>
              {appliedResult.value.steps.map((st, idx) => {
                const badge = outcomeBadge(st.state);
                return (
                  <div key={idx} class={styles.stepRow}>
                    <div class={styles.stepHead}>
                      <span class={styles.stepKey}>{st.key || `Passo ${idx + 1}`}</span>
                      <span style={{ color: badge.tone }}>{badge.label}</span>
                    </div>
                    {st.detail && <p class={styles.subtitle}>{st.detail}</p>}
                    {st.observed != null && (
                      <div class={`${styles.frameHex} mono`}>
                        OSSERVATO: {formatAnyVal(st.observed)}
                      </div>
                    )}
                    {st.rx && <div class={`${styles.frameHex} mono`}>RX {st.rx}</div>}
                  </div>
                );
              })}
            </div>
            <footer class={styles.actions}>
              <button type="button" class={styles.primaryBtn} onClick={closePlanSheet}>
                Chiudi
              </button>
            </footer>
          </div>
        )}

        {life === 'error' && err && (
          <div class={styles.body}>
            <div class={styles.errorBox}>
              <strong>
                {err.title} {err.code ? `(${err.code})` : ''}
              </strong>
              <p>{err.detail}</p>
              {err.code === 'interlock' && (
                <p class={styles.hint}>
                  Protezione attiva: su questo sito router 4G ed Elfin sono alimentati dall'uscita LOAD.
                </p>
              )}
              {err.code === 'settings_changed' && (
                <p class={styles.hint}>
                  Le impostazioni sul regolatore sono cambiate mentre il piano era aperto.
                </p>
              )}
            </div>
            <footer class={styles.actions}>
              <button type="button" class={styles.secondaryBtn} onClick={closePlanSheet}>
                Chiudi
              </button>
              {err.code === 'stale_settings' ? (
                <button
                  type="button"
                  class={styles.primaryBtn}
                  onClick={() => void refreshSettingsAndReplan()}
                >
                  Rileggi impostazioni e ripianifica
                </button>
              ) : (err.code === 'expired' || err.code === 'settings_changed') && currentSource.value ? (
                <button type="button" class={styles.primaryBtn} onClick={() => void replanCurrent()}>
                  Ripianifica
                </button>
              ) : null}
            </footer>
          </div>
        )}
      </div>
    </div>
  );
}
