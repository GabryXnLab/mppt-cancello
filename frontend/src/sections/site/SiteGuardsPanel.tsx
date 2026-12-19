import type { Schemas, SettingsValuesDecoded } from '@/core/api/types';
import { fmtDuration, fmtV } from '@/core/format';
import {
  evaluateSiteDraft,
  HARD_GUARD_CONSTANTS,
  linkPowerLabelIt,
  readDecodedCv,
  roleLabelIt,
  type LinkPowerMode,
  type SiteApiCapabilities,
  type SiteEditDraft,
  type SiteResolvedConfig,
} from './siteData';
import styles from './SiteSection.module.css';

interface SiteGuardsPanelProps {
  config: SiteResolvedConfig;
  draft: SiteEditDraft;
  capabilities: SiteApiCapabilities;
  isAdmin: boolean;
  hasAal2: boolean;
  isRecentAuth: boolean;
  authMode: string;
  currentRole: string | null;
  settingsValues: SettingsValuesDecoded | null | undefined;
  meta: Schemas['Meta'] | null;
  siteLoading: boolean;
  siteError: string | null;
  schemaError: string | null;
  onChangeDraft: (next: SiteEditDraft) => void;
  onResetDraft: () => void;
  onSubmitPlan: () => void;
  onRetryLoad: () => void;
}

function formatCvRange(range: { min: number; max: number }): string {
  return `${(range.min / 100).toFixed(2)} – ${(range.max / 100).toFixed(2)} V`;
}

export function SiteGuardsPanel({
  config,
  draft,
  capabilities,
  isAdmin,
  hasAal2,
  isRecentAuth,
  authMode,
  currentRole,
  settingsValues,
  meta,
  siteLoading,
  siteError,
  schemaError,
  onChangeDraft,
  onResetDraft,
  onSubmitPlan,
  onRetryLoad,
}: SiteGuardsPanelProps) {
  const canEdit = capabilities.siteSupported && capabilities.sitePlanSupported && isAdmin;
  const validation = evaluateSiteDraft(config, draft);
  const hasChanges = Object.keys(validation.patch).length > 0;

  const curChargeCv = readDecodedCv(settingsValues, 'charge_cv');
  const curFloatCv = readDecodedCv(settingsValues, 'float_cv');
  const curCutoffCv = readDecodedCv(settingsValues, 'cutoff_cv');
  const curReconnectCv = readDecodedCv(settingsValues, 'reconnect_cv');
  const curOvervoltCv = readDecodedCv(settingsValues, 'overvoltage_cv');

  const limitsOriginLabel =
    config.sources.limits === 'device-schema' ? 'device/schema' : 'standard gel 12 V';

  const setField = <K extends keyof SiteEditDraft>(key: K, value: SiteEditDraft[K]) => {
    onChangeDraft({ ...draft, [key]: value });
  };

  return (
    <section class={styles.guardsPanel} aria-label="Parametri e guardie di sito">
      {/* Banner stato capabilities / ruolo / be-81 */}
      {!capabilities.siteSupported ? (
        <div class={styles.pendingBanner} role="note">
          <div class={styles.pendingBannerHead}>
            <span class={styles.pendingBadge}>be-81</span>
            <span class="label-tech">SOLA LETTURA · CONFIGURAZIONE DI SITO</span>
          </div>
          <p class={styles.pendingLead}>
            Modifica impostazioni di sito tramite piano <code>critical</code> + MFA in arrivo con{' '}
            <strong>be-81</strong>.
          </p>
          <p class={styles.pendingSub}>
            Ruolo sessione: <strong>{roleLabelIt(currentRole)}</strong>
            {isAdmin && authMode === 'hestia' && (
              <> · MFA: {hasAal2 ? 'aal2 attivo' : 'richiesto per critical'}</>
            )}
            {isAdmin && authMode !== 'hestia' && <> · modalità simulazione admin</>}
            . Fino al rilascio di <code>/api/v1/site</code> vengono mostrati i parametri reali del
            sito insieme ai limiti letti da <code>GET /device/schema</code> e al fuso da{' '}
            <code>GET /meta</code>.
          </p>
        </div>
      ) : !isAdmin ? (
        <div class={styles.roleBanner} role="note">
          <div class="label-tech">SOLA LETTURA · PERMESSI INSUFFICIENTI</div>
          <p class={styles.pendingSub}>
            Accesso attuale: <strong>{roleLabelIt(currentRole)}</strong>. La modifica dei parametri
            di sito è consentita esclusivamente al ruolo <strong>Amministratore</strong> con piano{' '}
            <code>critical</code>, accesso recente ≤ 5 min e verifica MFA <code>aal2</code>.
          </p>
        </div>
      ) : (
        <div class={styles.adminReadyBanner} role="status">
          <div class={styles.pendingBannerHead}>
            <span class={styles.adminBadge}>ADMIN · CRITICAL + MFA</span>
            <span class="label-tech">
              {authMode === 'hestia'
                ? `${hasAal2 ? 'AAL2 ✓' : 'MFA AAL2 RICHIESTO'} · ${
                    isRecentAuth ? 'ACCESSO RECENTE ✓' : 'RIAUTENTICAZIONE RICHIESTA'
                  }`
                : 'MODO ADMIN ATTIVO'}
            </span>
          </div>
          <p class={styles.pendingSub}>
            Ogni modifica genera un piano di classe <code>critical</code> con frase di conferma,
            verifica MFA e registrazione nel log immutabile delle azioni.
          </p>
        </div>
      )}

      {(siteError || schemaError) && (
        <div class={styles.inlineWarnBox} role="alert">
          <div>
            <div class="label-tech" style={{ color: 'var(--risk-caution)' }}>
              AVVISO LETTURA PARZIALE
            </div>
            <p class={styles.pendingSub}>
              {siteError || schemaError} — mostrati i valori di riferimento noti del sito.
            </p>
          </div>
          <button type="button" class={styles.smallBtn} onClick={onRetryLoad}>
            Riprova
          </button>
        </div>
      )}

      {siteLoading && (
        <div class={styles.inlineLoadingBar} aria-live="polite">
          <span class="label-tech">SINCRONIZZAZIONE PARAMETRI SITO…</span>
        </div>
      )}

      {/* GRUPPO A: INTERBLOCCO COLLEGAMENTO E CARICO */}
      <div class={styles.guardGroup}>
        <div class={styles.groupHeader}>
          <div>
            <div class="label-tech">GRUPPO A · INTERBLOCCO FISICO</div>
            <h3 class={styles.groupTitle}>Alimentazione collegamento &amp; carico</h3>
          </div>
          <span class={styles.originTag}>
            {config.sources.fieldOrigins.link_power || config.sources.site}
          </span>
        </div>

        <div class={styles.ledgerRows}>
          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Alimentazione collegamento</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                link_power
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <select
                  class={styles.fieldSelect}
                  value={draft.link_power}
                  onChange={(e) =>
                    setField(
                      'link_power',
                      (e.currentTarget as HTMLSelectElement).value as LinkPowerMode,
                    )
                  }
                >
                  <option value="load">Uscita LOAD (load)</option>
                  <option value="battery">Diretta su Batteria (battery)</option>
                  <option value="unknown">Non confermata (unknown)</option>
                </select>
              ) : (
                <span class={`${styles.ledgerValue} mono`}>
                  {linkPowerLabelIt(config.linkPower)}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Controllo remoto uscita LOAD</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                may_touch_load
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.may_touch_load}
                  class={`${styles.switchBtn} ${draft.may_touch_load ? styles.switchOn : ''}`}
                  onClick={() => setField('may_touch_load', !draft.may_touch_load)}
                >
                  <span class={styles.switchThumb} />
                  <span class="mono">{draft.may_touch_load ? 'ABILITATO' : 'BLOCCATO'}</span>
                </button>
              ) : (
                <span
                  class={`${styles.lockPill} ${
                    config.mayTouchLoad ? styles.lockPillWarn : styles.lockPillSafe
                  } mono`}
                >
                  {config.mayTouchLoad ? 'true (abilitato)' : 'false · bloccato'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div class={styles.interlockNote}>
          <span class="label-tech" style={{ color: 'var(--risk-critical)' }}>
            COMANDI RIFIUTATI DALL’INTERBLOCCO
          </span>
          <p>
            Finché <code>link_power = load</code> o <code>may_touch_load = false</code>, il motore di
            guardia rifiuta <code>C0 04</code> (spegni uscita DC), <code>D0 0C</code> (modalità
            uscita) e qualsiasi innalzamento della soglia di stacco <code>D0 23</code>.
          </p>
        </div>
      </div>

      {/* GRUPPO B: CADENZE POLLING, TRAFFICO SIM & SERVIZIO */}
      <div class={styles.guardGroup}>
        <div class={styles.groupHeader}>
          <div>
            <div class="label-tech">GRUPPO B · POLLING &amp; TRAFFICO SIM</div>
            <h3 class={styles.groupTitle}>Cadenze lettura e servizio</h3>
          </div>
          <span class={styles.originTag}>
            {config.sources.tz === 'meta' ? 'GET /meta + sito' : 'pre-be-81'}
          </span>
        </div>

        <div class={styles.ledgerRows}>
          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Lettura B3 a riposo</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                poll_idle_s · ~{HARD_GUARD_CONSTANTS.estimatedIdleMbMonth} MB/mese
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    class={`${styles.fieldInput} tnum`}
                    value={draft.poll_idle_s}
                    onInput={(e) =>
                      setField('poll_idle_s', Number((e.currentTarget as HTMLInputElement).value))
                    }
                  />
                  <span class="mono">s</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>{config.pollIdleS} s</span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Lettura B3 in live</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                poll_live_s · ~{HARD_GUARD_CONSTANTS.estimatedLiveMbDay} MB/giorno · coda{' '}
                {config.liveTailS} s
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    min={1}
                    max={300}
                    class={`${styles.fieldInput} tnum`}
                    value={draft.poll_live_s}
                    onInput={(e) =>
                      setField('poll_live_s', Number((e.currentTarget as HTMLInputElement).value))
                    }
                  />
                  <span class="mono">s</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>{config.pollLiveS} s</span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Tetto mensile traffico SIM</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                sim_monthly_budget_mb
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    min={5}
                    placeholder="Illimitato"
                    class={`${styles.fieldInput} tnum`}
                    value={draft.sim_monthly_budget_mb}
                    onInput={(e) =>
                      setField(
                        'sim_monthly_budget_mb',
                        (e.currentTarget as HTMLInputElement).value,
                      )
                    }
                  />
                  <span class="mono">MB</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  {config.simMonthlyBudgetMb !== null
                    ? `${config.simMonthlyBudgetMb} MB`
                    : 'Non impostato'}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Fuso orario &amp; versione servizio</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                meta.tz · meta.version
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              <span class={`${styles.ledgerValue} tnum`}>
                {config.tz}
                {meta?.version ? ` · v${meta.version}` : ''}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* GRUPPO C: LIMITI BATTERIA DA DEVICE SCHEMA */}
      <div class={styles.guardGroup}>
        <div class={styles.groupHeader}>
          <div>
            <div class="label-tech">GRUPPO C · LIMITI BATTERIA GEL 12 V</div>
            <h3 class={styles.groupTitle}>Fasce sicure imposte dal server</h3>
          </div>
          <span class={styles.originTag}>{limitsOriginLabel}</span>
        </div>

        <div class={styles.ledgerRows}>
          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Tensione di carica (charge_cv)</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                {curChargeCv !== null
                  ? `Attuale regolatore: ${fmtV(curChargeCv / 100)}`
                  : 'Attuale regolatore: B2 non letto'}
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.rangeInputs}>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.charge_min_v}
                    aria-label="Carica minima in Volt"
                    onInput={(e) =>
                      setField('charge_min_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span>–</span>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.charge_max_v}
                    aria-label="Carica massima in Volt"
                    onInput={(e) =>
                      setField('charge_max_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span class="mono">V</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  {formatCvRange(config.limits.charge_cv)}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Tensione di float (float_cv)</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                {curFloatCv !== null
                  ? `Attuale regolatore: ${fmtV(curFloatCv / 100)}`
                  : 'Attuale regolatore: B2 non letto'}
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.rangeInputs}>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.float_min_v}
                    aria-label="Float minima in Volt"
                    onInput={(e) =>
                      setField('float_min_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span>–</span>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.float_max_v}
                    aria-label="Float massima in Volt"
                    onInput={(e) =>
                      setField('float_max_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span class="mono">V</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  {formatCvRange(config.limits.float_cv)}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Tensione di stacco (cutoff_cv)</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                {curCutoffCv !== null
                  ? `Attuale regolatore: ${fmtV(curCutoffCv / 100)}`
                  : 'Attuale regolatore: B2 non letto'}
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.rangeInputs}>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.cutoff_min_v}
                    aria-label="Stacco minimo in Volt"
                    onInput={(e) =>
                      setField('cutoff_min_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span>–</span>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.cutoff_max_v}
                    aria-label="Stacco massimo in Volt"
                    onInput={(e) =>
                      setField('cutoff_max_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span class="mono">V</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  {formatCvRange(config.limits.cutoff_cv)}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Margine riaggancio sopra stacco</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                reconnect_margin_cv
                {curReconnectCv !== null ? ` · soglia attuale ${fmtV(curReconnectCv / 100)}` : ''}
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.reconnect_margin_v}
                    onInput={(e) =>
                      setField('reconnect_margin_v', (e.currentTarget as HTMLInputElement).value)
                    }
                  />
                  <span class="mono">V</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  +{(config.limits.reconnect_margin_cv / 100).toFixed(2)} V
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Margine sovratensione sopra carica</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                overvoltage_margin_cv
                {curOvervoltCv !== null ? ` · soglia attuale ${fmtV(curOvervoltCv / 100)}` : ''}
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    step="0.05"
                    class={`${styles.fieldInputSm} tnum`}
                    value={draft.overvoltage_margin_v}
                    onInput={(e) =>
                      setField(
                        'overvoltage_margin_v',
                        (e.currentTarget as HTMLInputElement).value,
                      )
                    }
                  />
                  <span class="mono">V</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  +{(config.limits.overvoltage_margin_cv / 100).toFixed(2)} V
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* GRUPPO D: AZIONI A TEMPO & BILANCI DI GUARDIA */}
      <div class={styles.guardGroup}>
        <div class={styles.groupHeader}>
          <div>
            <div class="label-tech">GRUPPO D · AZIONI A TEMPO &amp; BILANCI</div>
            <h3 class={styles.groupTitle}>Durate massime e quote giornaliere</h3>
          </div>
          <span class={styles.originTag}>control::guard</span>
        </div>

        <div class={styles.ledgerRows}>
          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Durata max blocco carica (C0 02)</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                max_block_charge_s · ripristino automatico a scadenza
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    class={`${styles.fieldInput} tnum`}
                    value={draft.max_block_charge_min}
                    onInput={(e) =>
                      setField(
                        'max_block_charge_min',
                        Number((e.currentTarget as HTMLInputElement).value),
                      )
                    }
                  />
                  <span class="mono">min</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>
                  {fmtDuration(config.maxBlockChargeS)}
                </span>
              )}
            </div>
          </div>

          <div class={styles.ledgerRow}>
            <div class={styles.ledgerKeyCol}>
              <div class={styles.ledgerLabel}>Durata max spegnimento LOAD (C0 04)</div>
              <div class="mono" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)' }}>
                max_load_off_s · protetto da interblocco sito
              </div>
            </div>
            <div class={styles.ledgerValCol}>
              {canEdit ? (
                <div class={styles.inputWithUnit}>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    class={`${styles.fieldInput} tnum`}
                    value={draft.max_load_off_min}
                    onInput={(e) =>
                      setField(
                        'max_load_off_min',
                        Number((e.currentTarget as HTMLInputElement).value),
                      )
                    }
                  />
                  <span class="mono">min</span>
                </div>
              ) : (
                <span class={`${styles.ledgerValue} tnum`}>{fmtDuration(config.maxLoadOffS)}</span>
              )}
            </div>
          </div>
        </div>

        <div class={styles.hardGuardsStrip}>
          <div class={styles.hardGuardCell}>
            <span class="label-tech">SCRITTURE / PARAMETRO</span>
            <strong class="tnum">{HARD_GUARD_CONSTANTS.writesPerParamDay} / giorno</strong>
          </div>
          <div class={styles.hardGuardCell}>
            <span class="label-tech">SCRITTURE TOTALI</span>
            <strong class="tnum">{HARD_GUARD_CONSTANTS.writesTotalDay} / giorno</strong>
          </div>
          <div class={styles.hardGuardCell}>
            <span class="label-tech">AZIONI AUTOMAZIONI</span>
            <strong class="tnum">{HARD_GUARD_CONSTANTS.ruleActionsDay} / giorno</strong>
          </div>
          <div class={styles.hardGuardCell}>
            <span class="label-tech">PAUSA COMMUTAZIONI LOAD</span>
            <strong class="tnum">{HARD_GUARD_CONSTANTS.loadSwitchGapS} s</strong>
          </div>
          <div class={styles.hardGuardCell}>
            <span class="label-tech">FRESCHEZZA B2 RICHIESTA</span>
            <strong class="tnum">{Math.round(HARD_GUARD_CONSTANTS.settingsMaxAgeS / 60)} min</strong>
          </div>
        </div>
      </div>

      {/* BARRA AZIONI ADMIN QUANDO BE-81 È ATTIVA */}
      {canEdit && (
        <div class={styles.editDock}>
          {validation.warnings.length > 0 && (
            <div class={styles.draftWarnings}>
              {validation.warnings.map((w, i) => (
                <p key={i}>▲ {w}</p>
              ))}
            </div>
          )}
          {validation.errors.length > 0 && (
            <div class={styles.draftErrors}>
              {validation.errors.map((err, i) => (
                <p key={i}>{err}</p>
              ))}
            </div>
          )}
          <div class={styles.editDockActions}>
            <button
              type="button"
              class={styles.secondaryBtn}
              disabled={!hasChanges}
              onClick={onResetDraft}
            >
              Ripristina valori
            </button>
            <button
              type="button"
              class={styles.primaryBtn}
              disabled={!hasChanges || !validation.valid}
              onClick={onSubmitPlan}
            >
              Pianifica modifica (critical + MFA)
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
