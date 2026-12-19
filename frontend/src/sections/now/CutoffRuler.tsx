import type { SettingsValuesDecoded } from '@/core/api/types';
import { fmtAge, fmtV } from '@/core/format';
import styles from './now.module.css';

interface CutoffRulerProps {
  battV: number;
  settingsValues: SettingsValuesDecoded | null | undefined;
  settingsAgeS: number | null | undefined;
  isOperator: boolean;
  refreshBusy: boolean;
  onRefreshSettings: () => void;
  stale: boolean;
}

function cvToV(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val / 100 : null;
}

function clampPct(v: number): number {
  return Math.max(1, Math.min(99, v));
}

export function CutoffRuler({
  battV,
  settingsValues,
  settingsAgeS,
  isOperator,
  refreshBusy,
  onRefreshSettings,
  stale,
}: CutoffRulerProps) {
  const cutoffV = cvToV(settingsValues?.cutoff_cv);
  const reconnectV = cvToV(settingsValues?.reconnect_cv);
  const floatV = cvToV(settingsValues?.float_cv);
  const chargeV = cvToV(settingsValues?.charge_cv);

  const marginV = cutoffV !== null ? battV - cutoffV : null;

  let marginColor = 'var(--ink-secondary)';
  let marginLabel = 'SOGLIE NON LETTE';

  if (marginV !== null) {
    if (marginV <= 0) {
      marginColor = 'var(--risk-critical)';
      marginLabel = 'SOTTO SOGLIA STACCO';
    } else if (marginV <= 0.5) {
      marginColor = 'var(--risk-critical)';
      marginLabel = 'MARGINE CRITICO';
    } else if (marginV <= 1.0 || (reconnectV !== null && battV < reconnectV)) {
      marginColor = 'var(--risk-danger)';
      marginLabel = 'MARGINE BASSO';
    } else if (marginV <= 1.5) {
      marginColor = 'var(--risk-caution)';
      marginLabel = 'ATTENZIONE';
    } else {
      marginColor = 'var(--energy-float)';
      marginLabel = 'MARGINE SICURO';
    }
  }

  const formattedMargin =
    marginV === null
      ? '—'
      : `${marginV >= 0 ? '+' : '−'}${Math.abs(marginV).toFixed(2)} V`;

  // Calcolo scala calibrata
  const minV = cutoffV !== null ? Math.min(cutoffV - 0.55, battV - 0.25) : 9.8;
  const maxAnchor = chargeV ?? floatV ?? (cutoffV !== null ? cutoffV + 3.8 : 14.6);
  const maxV = Math.max(maxAnchor + 0.45, battV + 0.25);
  const span = Math.max(0.5, maxV - minV);
  const toPct = (v: number) => clampPct(((v - minV) / span) * 100);

  const cutoffPct = cutoffV !== null ? toPct(cutoffV) : null;
  const reconnectPct = reconnectV !== null ? toPct(reconnectV) : null;
  const floatPct = floatV !== null ? toPct(floatV) : null;
  const chargePct = chargeV !== null ? toPct(chargeV) : null;
  const battPct = toPct(battV);

  const zCritW = cutoffPct ?? 0;
  const zHystEnd = reconnectPct ?? cutoffPct ?? 0;
  const zHystW = Math.max(0, zHystEnd - zCritW);
  const zSafeEnd = floatPct ?? chargePct ?? 100;
  const zSafeW = Math.max(0, zSafeEnd - zHystEnd);
  const zChargeW = Math.max(0, 100 - zSafeEnd);

  return (
    <section class={`${styles.rulerPanel} ${stale ? styles.staleSurface : ''}`} aria-label="Margine di stacco batteria">
      <div class={styles.rulerTop}>
        <div>
          <div class="label-tech">MARGINE SOPRA LO STACCO</div>
          <div class={styles.marginReadout}>
            <span class={styles.marginVolt} style={{ color: marginColor }}>
              {formattedMargin}
            </span>
            <span class={styles.marginTag} style={{ color: marginColor }}>
              {marginLabel}
            </span>
          </div>
        </div>

        {settingsAgeS != null && (
          <span class="label-tech tnum">Soglie lette {fmtAge(settingsAgeS)}</span>
        )}
      </div>

      {cutoffV !== null ? (
        <div class={styles.scaleWrap}>
          {cutoffPct !== null && (
            <span class={styles.scaleTickTag} style={{ left: `${cutoffPct}%`, color: 'var(--risk-critical)' }}>
              STACCO
            </span>
          )}
          {floatPct !== null && (
            <span class={styles.scaleTickTag} style={{ left: `${floatPct}%`, color: 'var(--energy-float)' }}>
              FLOAT
            </span>
          )}

          <div class={styles.scaleTrack} role="img" aria-label={`Batteria a ${fmtV(battV)}, stacco a ${fmtV(cutoffV)}, margine ${formattedMargin}`}>
            <div class={styles.zoneCritical} style={{ width: `${zCritW}%` }} />
            <div class={styles.zoneHysteresis} style={{ width: `${zHystW}%` }} />
            <div class={styles.zoneSafe} style={{ width: `${zSafeW}%` }} />
            <div class={styles.zoneCharge} style={{ width: `${zChargeW}%` }} />
          </div>

          {cutoffPct !== null && (
            <div class={styles.scaleTick} style={{ left: `${cutoffPct}%`, backgroundColor: 'var(--risk-critical)' }} />
          )}
          {reconnectPct !== null && (
            <div class={styles.scaleTick} style={{ left: `${reconnectPct}%`, backgroundColor: 'var(--risk-caution)' }} />
          )}
          {floatPct !== null && (
            <div class={styles.scaleTick} style={{ left: `${floatPct}%`, backgroundColor: 'var(--energy-float)' }} />
          )}
          {chargePct !== null && (
            <div class={styles.scaleTick} style={{ left: `${chargePct}%`, backgroundColor: 'var(--energy-absorb)' }} />
          )}

          <div class={styles.needle} style={{ left: `${battPct}%` }}>
            <div class={styles.needleHead} style={{ backgroundColor: marginColor }} />
          </div>

          {reconnectPct !== null && (
            <span
              class={styles.scaleTickTag}
              style={{ left: `${reconnectPct}%`, top: 'auto', bottom: '-2px', color: 'var(--risk-caution)' }}
            >
              RIAGG.
            </span>
          )}
          {chargePct !== null && (
            <span
              class={styles.scaleTickTag}
              style={{ left: `${chargePct}%`, top: 'auto', bottom: '-2px', color: 'var(--energy-absorb)' }}
            >
              CARICA
            </span>
          )}
        </div>
      ) : (
        <div class={styles.simRow}>
          <span class={styles.contextNote}>
            Soglie di stacco e carica non ancora lette dal regolatore.
          </span>
          <button
            type="button"
            class={styles.bannerAction}
            disabled={!isOperator || refreshBusy}
            onClick={onRefreshSettings}
          >
            {refreshBusy ? 'Lettura…' : 'Rileggi impostazioni'}
          </button>
        </div>
      )}

      <div class={styles.thresholdRow}>
        <div class={styles.thresholdCell}>
          <span class="label-tech">STACCO LOAD</span>
          <span class={styles.thresholdVolt} style={{ color: 'var(--risk-critical)' }}>
            {fmtV(cutoffV)}
          </span>
        </div>
        <div class={styles.thresholdCell}>
          <span class="label-tech">RIAGGANCIO</span>
          <span class={styles.thresholdVolt} style={{ color: 'var(--risk-caution)' }}>
            {fmtV(reconnectV)}
          </span>
        </div>
        <div class={styles.thresholdCell}>
          <span class="label-tech">MANTENIMENTO</span>
          <span class={styles.thresholdVolt} style={{ color: 'var(--energy-float)' }}>
            {fmtV(floatV)}
          </span>
        </div>
        <div class={styles.thresholdCell}>
          <span class="label-tech">CARICA MAX</span>
          <span class={styles.thresholdVolt} style={{ color: 'var(--energy-absorb)' }}>
            {fmtV(chargeV)}
          </span>
        </div>
      </div>

      <p class={styles.interlockNote}>
        Sotto la soglia di stacco si spegne anche l&apos;uscita LOAD che alimenta router 4G ed Elfin: il
        cancello resta offline finché il sole non ricarica la batteria oltre il riaggancio.
      </p>
    </section>
  );
}
