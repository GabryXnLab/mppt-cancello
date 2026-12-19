import { useEffect, useState } from 'preact/hooks';
import type { DeviceParamSchema, Schemas } from '@/core/api/types';
import { riskColorVar, riskLabel } from '@/core/format';
import {
  buildComparisonMatrix,
  formatCodeHex,
  type MatrixRow,
} from './profileMeta';
import styles from './ProfilesSection.module.css';

interface DeltaMatrixProps {
  profile: Schemas['Profile'];
  baselineProfile: Schemas['Profile'] | null;
  schemaParams: DeviceParamSchema[] | null;
  schemaFallback: boolean;
}

function VectorScaleBar({ row }: { row: MatrixRow }) {
  const { desc, currentRaw, targetRaw, knownCurrent, isDelta } = row;
  if (
    !isDelta ||
    !knownCurrent ||
    currentRaw == null ||
    typeof targetRaw !== 'number' ||
    (desc.kind !== 'cv' && desc.kind !== 'ca' && desc.kind !== 'int')
  ) {
    return null;
  }

  const lo = Math.min(desc.effectiveMin, currentRaw, targetRaw);
  const hi = Math.max(desc.effectiveMax, currentRaw, targetRaw);
  if (hi <= lo) return null;

  const toX = (v: number) => 4 + ((v - lo) / (hi - lo)) * 92;
  const x1 = toX(currentRaw);
  const x2 = toX(targetRaw);
  const color = riskColorVar(row.riskClass);

  return (
    <svg
      class={styles.vectorRailSvg}
      viewBox="0 0 100 12"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line x1="4" y1="6" x2="96" y2="6" stroke="rgba(255,255,255,0.14)" stroke-width="1" />
      <line x1={x1} y1="6" x2={x2} y2="6" stroke={color} stroke-width="2" stroke-linecap="round" />
      <circle cx={x1} cy="6" r="2.2" fill="#050506" stroke="rgba(255,255,255,0.75)" stroke-width="1.2" />
      <circle cx={x2} cy="6" r="2.6" fill={color} />
    </svg>
  );
}

function formatRawHint(raw: unknown): string {
  if (raw == null) return '—';
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
}

function MatrixRowView({
  row,
  schemaFallback,
  showBaselineCol,
}: {
  row: MatrixRow;
  schemaFallback: boolean;
  showBaselineCol: boolean;
}) {
  const codeHex = formatCodeHex(row.desc.code);
  const accent = row.isDelta ? riskColorVar(row.riskClass) : 'rgba(255, 255, 255, 0.10)';
  const riskColor = riskColorVar(row.riskClass);

  return (
    <div
      class={`${styles.matrixRow} ${row.isDelta ? styles.matrixRowDelta : styles.matrixRowAligned} ${
        !row.relevant ? styles.matrixRowMuted : ''
      }`}
      style={{ '--row-accent': accent } as Record<string, string>}
    >
      <div class={styles.rowParamCell}>
        <div class={styles.rowTitleLine}>
          <span class={styles.rowLabel}>{row.desc.labelIt}</span>
          <span
            class={styles.rowRiskChip}
            style={{
              color: riskColor,
              borderColor: row.isDelta ? riskColor : 'var(--line-hair)',
            }}
          >
            {riskLabel(row.riskClass)}
          </span>
        </div>

        <div class={styles.rowTechLine}>
          <span class="mono">{row.key}</span>
          {codeHex && <span class="mono">· {codeHex}</span>}
          {!row.relevant && row.relevanceReason && (
            <span class={styles.rowNoteWarn}>· {row.relevanceReason}</span>
          )}
          {schemaFallback && (
            <span class="mono">· grezzo: {formatRawHint(row.targetRaw)}</span>
          )}
        </div>
      </div>

      <div class={styles.rowVectorCell}>
        <div class={styles.vectorPair}>
          <div class={styles.vectorSide}>
            <span class={styles.vectorSideLabel}>ATTUALE</span>
            <span
              class={`${styles.vectorCurrentVal} tnum ${
                !row.knownCurrent ? styles.vectorMissingVal : ''
              }`}
            >
              {row.currentFormatted}
            </span>
          </div>

          <div class={styles.vectorBridge}>
            <span
              class={`${styles.vectorArrow} ${
                row.isDelta ? styles.vectorArrowActive : styles.vectorArrowCalm
              }`}
              style={row.isDelta ? { color: riskColor } : undefined}
              aria-hidden="true"
            >
              {row.isDelta ? '──▶' : '═'}
            </span>
            <span
              class={`${styles.vectorDeltaTag} tnum`}
              style={
                row.isDelta
                  ? { color: riskColor, borderColor: riskColor }
                  : { color: 'var(--ink-muted)', borderColor: 'var(--line-hair)' }
              }
            >
              {row.delta.text}
            </span>
          </div>

          <div class={`${styles.vectorSide} ${styles.vectorSideRight}`}>
            <span class={styles.vectorSideLabel}>PROFILO</span>
            <span
              class={`${styles.vectorTargetVal} tnum ${
                row.isDelta ? styles.vectorTargetHighlight : ''
              }`}
            >
              {row.targetFormatted}
            </span>
          </div>
        </div>

        <VectorScaleBar row={row} />

        {showBaselineCol && row.baselineFormatted !== null && row.differsFromBaseline && (
          <div class={`${styles.baselineRefLine} tnum`}>
            <span>◆ baseline: {row.baselineFormatted}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function DeltaMatrix({
  profile,
  baselineProfile,
  schemaParams,
  schemaFallback,
}: DeltaMatrixProps) {
  const { deltaRows, alignedRows, unknownRows, omittedParams, diffAvailable } = buildComparisonMatrix({
    profile,
    baselineProfile,
    schemaParams,
  });

  // Se diff === 0 (es. baseline allineata) espande di default i parametri così la matrice resta informativa
  const [showAligned, setShowAligned] = useState<boolean>(deltaRows.length === 0);
  const [showOmitted, setShowOmitted] = useState<boolean>(false);

  useEffect(() => {
    setShowAligned(deltaRows.length === 0);
    setShowOmitted(false);
  }, [profile.id, deltaRows.length]);

  const showBaselineCol = Boolean(baselineProfile && profile.id !== baselineProfile.id);

  const countByClass = deltaRows.reduce(
    (acc, r) => {
      acc[r.riskClass] = (acc[r.riskClass] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <div class={styles.matrixWrap}>
      <div class={styles.matrixHeaderBar}>
        <div class={styles.matrixTitleGroup}>
          <span class="label-tech">
            MATRICE DELTA · ATTUALE → {profile.id.toUpperCase()}
          </span>
          {schemaFallback && (
            <span class={styles.fallbackTag}>
              MODALITÀ FALLBACK · SCHEMA 503 (VALORI GREZZI VISIBILI)
            </span>
          )}
        </div>

        <div class={styles.matrixCounters}>
          {diffAvailable ? (
            <>
              <span class={`${styles.counterChip} tnum`}>
                <strong>{deltaRows.length}</strong> delta
              </span>
              <span class={`${styles.counterChip} tnum`}>
                <strong>{alignedRows.length}</strong> allineati
              </span>
              {(['critical', 'danger', 'caution', 'safe'] as const).map((cls) =>
                countByClass[cls] ? (
                  <span
                    key={cls}
                    class={`${styles.counterRiskChip} tnum`}
                    style={{ color: riskColorVar(cls), borderColor: riskColorVar(cls) }}
                  >
                    {countByClass[cls]} {riskLabel(cls).toLowerCase()}
                  </span>
                ) : null,
              )}
            </>
          ) : (
            <span class={`${styles.counterChip} tnum`}>
              <strong>{unknownRows.length}</strong> parametri salvati · B2 non letta
            </span>
          )}
        </div>
      </div>

      {diffAvailable && deltaRows.length === 0 && (
        <div class={styles.alignedBanner}>
          <span class={styles.alignedDot} aria-hidden="true" />
          <div>
            <strong>0 delta dal regolatore:</strong> tutte le {alignedRows.length} impostazioni incluse in «
            {profile.name}» coincidono con l’attuale B2.
          </div>
        </div>
      )}

      {!diffAvailable && (
        <div class={styles.noticeCautionStrip}>
          <span>
            Le impostazioni attuali (B2) non sono ancora disponibili sul server: mostro i valori salvati del
            profilo senza confronto delta.
          </span>
        </div>
      )}

      {/* Intestazione colonne su desktop */}
      {(deltaRows.length > 0 || (diffAvailable && showAligned && alignedRows.length > 0) || unknownRows.length > 0) && (
        <div class={styles.matrixColHead} aria-hidden="true">
          <span class="label-tech">PARAMETRO &amp; REGISTRO</span>
          <span class="label-tech">VETTORE DI TRANSIZIONE (ATTUALE → PROFILO)</span>
        </div>
      )}

      {/* Vettori delta attivi */}
      {deltaRows.length > 0 && (
        <div class={styles.matrixRows}>
          {deltaRows.map((row) => (
            <MatrixRowView
              key={row.key}
              row={row}
              schemaFallback={schemaFallback}
              showBaselineCol={showBaselineCol}
            />
          ))}
        </div>
      )}

      {/* Righe senza B2 (fallback 503) */}
      {!diffAvailable && unknownRows.length > 0 && (
        <div class={styles.matrixRows}>
          {unknownRows.map((row) => (
            <MatrixRowView
              key={row.key}
              row={row}
              schemaFallback={schemaFallback}
              showBaselineCol={showBaselineCol}
            />
          ))}
        </div>
      )}

      {/* Toggle per i parametri già allineati */}
      {diffAvailable && alignedRows.length > 0 && (
        <div class={styles.alignedToggleBar}>
          <button
            type="button"
            class={styles.toggleAlignedBtn}
            onClick={() => setShowAligned((v) => !v)}
            aria-expanded={showAligned}
          >
            <span>
              {showAligned
                ? `Nascondi i ${alignedRows.length} parametri già allineati`
                : `Mostra anche ${alignedRows.length} parametri già allineati`}
            </span>
            <span class="mono">{showAligned ? '▲' : '▼'}</span>
          </button>
        </div>
      )}

      {diffAvailable && showAligned && alignedRows.length > 0 && (
        <div class={styles.matrixRows}>
          {alignedRows.map((row) => (
            <MatrixRowView
              key={row.key}
              row={row}
              schemaFallback={schemaFallback}
              showBaselineCol={showBaselineCol}
            />
          ))}
        </div>
      )}

      {/* Nota per profili parziali */}
      {omittedParams.length > 0 && (
        <div class={styles.omittedBox}>
          <button
            type="button"
            class={styles.omittedToggle}
            onClick={() => setShowOmitted((v) => !v)}
            aria-expanded={showOmitted}
          >
            <span class="tnum">
              Profilo parziale: {omittedParams.length} parametri del regolatore non sono inclusi (restano
              invariati all’applicazione)
            </span>
            <span class="mono">{showOmitted ? '−' : '+'}</span>
          </button>
          {showOmitted && (
            <div class={styles.omittedList}>
              {omittedParams.map((p) => (
                <span key={p.key} class={`${styles.omittedPill} mono`}>
                  {p.labelIt} ({p.key})
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
