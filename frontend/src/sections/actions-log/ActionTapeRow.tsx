import { fmtAge, fmtDateTime, fmtDuration, fmtTime, riskColorVar, riskLabel } from '@/core/format';
import { navigate } from '@/core/router';
import { getKindMeta, getOutcomeMeta, type NormalizedAction } from './actionsData';
import { formatActionTargetValue } from './frameDecoder';
import { FrameDecoderPanel } from './FrameDecoderPanel';
import styles from './ActionsLogSection.module.css';

interface ActionTapeRowProps {
  item: NormalizedAction;
  nowUnix: number;
  expanded: boolean;
  onToggle: () => void;
  onFilterByPlan: (planId: string) => void;
  detailLoading: boolean;
  detailError: string | null;
  detailApiAvailable: boolean;
}

export function ActionTapeRow({
  item,
  nowUnix,
  expanded,
  onToggle,
  onFilterByPlan,
  detailLoading,
  detailError,
  detailApiAvailable,
}: ActionTapeRowProps) {
  const kindMeta = getKindMeta(item.kind);
  const outcome = getOutcomeMeta(item.state);
  const riskColor = riskColorVar(item.riskClass);

  const beforeFmt = formatActionTargetValue(item.key, item.kind, item.before);
  const afterFmt = formatActionTargetValue(item.key, item.kind, item.after);
  const observedFmt = formatActionTargetValue(item.key, item.kind, item.observed);

  const hasDiffValues =
    item.before !== null || item.after !== null || item.observed !== null;
  const hasObservedMismatch =
    item.observed !== null &&
    item.after !== null &&
    JSON.stringify(item.observed) !== JSON.stringify(item.after);

  const ageS = Math.max(0, nowUnix - item.ts);
  const hasFrames = Boolean(item.tx || item.rx);

  return (
    <article
      class={`${styles.tapeRow} ${expanded ? styles.tapeRowExpanded : ''} ${item.isOptimistic ? styles.tapeRowFresh : ''}`}
      style={{ '--row-outcome': outcome.colorVar } as Record<string, string>}
    >
      <button
        type="button"
        class={styles.tapeRowTrigger}
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span class={styles.rowStripe} aria-hidden="true" />

        {/* Colonna 1: Timestamp + ID */}
        <div class={styles.colTime}>
          <span class={`${styles.timeMain} tnum`}>{fmtTime(item.ts)}</span>
          <span class={`${styles.timeSub} tnum`}>
            {fmtDateTime(item.ts).split(',')[0]} ·{' '}
            {item.id !== null ? `#${item.id}` : 'LIVE'}
          </span>
        </div>

        {/* Colonna 2: Tipo + Classe */}
        <div class={styles.colBadges}>
          <span class={`${styles.kindChip} mono`} title={kindMeta.label}>
            {kindMeta.tag}
          </span>
          <span
            class={`${styles.classChip} mono`}
            style={{ color: riskColor, borderColor: riskColor }}
          >
            {riskLabel(item.riskClass)}
          </span>
        </div>

        {/* Colonna 3: Chiave e delta sintetico */}
        <div class={styles.colAction}>
          <div class={styles.actionMainLine}>
            <span class={styles.actionTitle}>{item.keyLabel}</span>
            {item.key && item.key !== item.keyLabel && (
              <span class={`${styles.actionKeyMono} mono`}>{item.key}</span>
            )}
          </div>
          {(hasDiffValues || item.durationS !== null) && (
            <div class={`${styles.actionInlineDelta} tnum`}>
              {item.before !== null || item.after !== null ? (
                <span>
                  {beforeFmt.primary} → <strong>{afterFmt.primary}</strong>
                </span>
              ) : null}
              {item.observed !== null && (
                <span class={hasObservedMismatch ? styles.mismatchTag : styles.observedInline}>
                  oss. {observedFmt.primary}
                </span>
              )}
              {item.durationS !== null && (
                <span class={styles.durationInline}>durata {fmtDuration(item.durationS)}</span>
              )}
            </div>
          )}
        </div>

        {/* Colonna 4: Attore + Origine */}
        <div class={styles.colActor}>
          <span class={styles.actorText}>{item.parsedActor.displayLabel}</span>
          <span class={`${styles.originText} mono`}>
            {item.parsedActor.originLabel}
            {item.step !== null ? ` · passo ${item.step}` : ''}
          </span>
        </div>

        {/* Colonna 5: Esito + indicatori + chevron */}
        <div class={styles.colOutcome}>
          <span
            class={`${styles.outcomeTag} mono`}
            style={{
              color: outcome.colorVar,
              backgroundColor: outcome.dimVar,
              borderColor: outcome.colorVar,
            }}
          >
            {outcome.shortLabel}
          </span>
          {hasFrames && <span class={`${styles.hexPresence} mono`}>TX/RX</span>}
          <span class={`${styles.chevron} ${expanded ? styles.chevronOpen : ''}`} aria-hidden="true">
            ▸
          </span>
        </div>
      </button>

      {expanded && (
        <div class={styles.rowDrawer} role="region" aria-label={`Dettaglio azione ${item.id ?? ''}`}>
          {/* Valori prima -> dopo / osservato / durata */}
          <div class={styles.drawerGrid}>
            <div class={styles.metaCell}>
              <span class="label-tech">PRIMA → DOPO</span>
              <div class={`${styles.diffValueLine} tnum`}>
                <span class={styles.valMuted}>
                  {beforeFmt.primary}
                  {beforeFmt.rawTag ? ` (${beforeFmt.rawTag})` : ''}
                </span>
                <span class={styles.valArrow}>→</span>
                <span class={styles.valStrong}>
                  {afterFmt.primary}
                  {afterFmt.rawTag ? ` (${afterFmt.rawTag})` : ''}
                </span>
              </div>
            </div>

            <div class={styles.metaCell}>
              <span class="label-tech">VALORE OSSERVATO (RILETTURA)</span>
              <div
                class={`${styles.metaValue} tnum ${hasObservedMismatch ? styles.metaValueWarn : ''}`}
              >
                {observedFmt.primary}
                {observedFmt.rawTag ? ` (${observedFmt.rawTag})` : ''}
                {hasObservedMismatch && ' · diverge dal valore atteso'}
              </div>
            </div>

            <div class={styles.metaCell}>
              <span class="label-tech">DURATA A TEMPO</span>
              <div class={`${styles.metaValue} tnum`}>
                {item.durationS !== null ? fmtDuration(item.durationS) : '—'}
              </div>
            </div>

            <div class={styles.metaCell}>
              <span class="label-tech">ORIGINE & ATTORE</span>
              <div class={styles.metaValue}>
                <span class={styles.inlineMonoTag}>{item.origin || '—'}</span> ·{' '}
                <span class={styles.inlineMonoTag}>{item.actor}</span>
              </div>
            </div>

            <div class={styles.metaCell}>
              <span class="label-tech">PIANO & PASSO</span>
              <div class={`${styles.metaValue} tnum`}>
                {item.planId ? (
                  <>
                    <span class={styles.inlineMonoTag}>{item.planId}</span>
                    {item.step !== null ? ` · step ${item.step}` : ''}
                  </>
                ) : (
                  <span>—</span>
                )}
              </div>
            </div>

            <div class={styles.metaCell}>
              <span class="label-tech">MARCA TEMPORALE</span>
              <div class={`${styles.metaValue} tnum`}>
                {fmtDateTime(item.ts)} ({fmtTime(item.ts)} · {fmtAge(ageS)})
              </div>
            </div>
          </div>

          {item.detail && (
            <div
              class={`${styles.detailStrip} ${
                item.state === 'rejected' || item.state === 'failed'
                  ? styles.detailStripErr
                  : item.state === 'unverified'
                    ? styles.detailStripWarn
                    : ''
              }`}
            >
              <span class="label-tech">DETTAGLIO ESITO</span>
              <p class={styles.detailText}>{item.detail}</p>
            </div>
          )}

          {/* Decodifica esadecimale TX / RX */}
          <FrameDecoderPanel
            tx={item.tx}
            rx={item.rx}
            detailLoading={detailLoading}
            detailError={detailError}
            detailApiAvailable={detailApiAvailable}
          />

          {/* Salti di navigazione e contesto */}
          <div class={styles.drawerActions}>
            {item.parsedActor.navTarget && (
              <button
                type="button"
                class={styles.jumpBtnPrimary}
                onClick={() => navigate(item.parsedActor.navTarget!.path)}
              >
                {item.parsedActor.navTarget.label}
                {item.parsedActor.navTarget.targetId
                  ? ` (${item.parsedActor.navTarget.targetId})`
                  : ''}{' '}
                →
              </button>
            )}

            {item.planId && (
              <button
                type="button"
                class={styles.jumpBtn}
                onClick={() => onFilterByPlan(item.planId!)}
              >
                Mostra tutti i passi del piano
              </button>
            )}

            {item.kind === 'raw' ? (
              <button
                type="button"
                class={styles.jumpBtn}
                onClick={() => navigate('/diagnostica')}
              >
                Console RAW & frame →
              </button>
            ) : (
              <button
                type="button"
                class={styles.jumpBtn}
                onClick={() => navigate('/controllo')}
              >
                Apri in Controllo →
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
