import { useEffect, useState } from 'preact/hooks';
import type { DeviceLimits, DeviceParamSchema, SettingsValuesDecoded } from '@/core/api/types';
import { hasRequiredRole } from '@/core/auth/store';
import { fmtV, riskColorVar, riskLabel } from '@/core/format';
import {
  computeEffectiveBounds,
  evaluateParamRelevance,
  getParamDraftValue,
  parseVoltInputToCv,
  requiredRoleForClass,
  RULER_META,
  RULER_VOLTAGE_KEYS,
  type RulerVoltageKey,
} from './controlMeta';
import styles from './VoltageRuler.module.css';

interface VoltageRulerProps {
  paramsByKey: Map<string, DeviceParamSchema>;
  limits?: DeviceLimits;
  settingsValues?: SettingsValuesDecoded | null;
  drafts: Record<string, number>;
  liveBattV: number | null;
  stale: boolean;
  selectedKey: RulerVoltageKey;
  onSelectKey: (key: RulerVoltageKey) => void;
  onChangeDraft: (key: string, value: number) => void;
  onResetDraft: (key: string) => void;
}

const RULER_H = 460;
const PAD_TOP = 24;
const PAD_BOT = 24;
const TRACK_H = RULER_H - PAD_TOP - PAD_BOT;
const MIN_CALLOUT_GAP = 44;

function clamp(n: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function fmtCv(cv: number | null | undefined): string {
  if (cv == null || Number.isNaN(cv)) return '—';
  return `${(cv / 100).toFixed(2)} V`;
}

interface RulerPin {
  key: RulerVoltageKey;
  param: DeviceParamSchema;
  valueCv: number;
  currentCv: number | null;
  dirty: boolean;
  trueY: number;
  calloutY: number;
  accent: string;
  relevant: boolean;
}

export function VoltageRuler({
  paramsByKey,
  limits,
  settingsValues,
  drafts,
  liveBattV,
  stale,
  selectedKey,
  onSelectKey,
  onChangeDraft,
  onResetDraft,
}: VoltageRulerProps) {
  const availableKeys = RULER_VOLTAGE_KEYS.filter((k) => paramsByKey.has(k));
  const activeKey = paramsByKey.has(selectedKey)
    ? selectedKey
    : availableKeys[0] || 'cutoff_voltage';

  const activeParam = paramsByKey.get(activeKey);
  const activeDraft = activeParam ? getParamDraftValue(activeParam, drafts) : 0;

  const [voltText, setVoltText] = useState<string>((activeDraft / 100).toFixed(2));
  useEffect(() => {
    setVoltText((activeDraft / 100).toFixed(2));
  }, [activeKey, activeDraft]);

  if (availableKeys.length === 0 || !activeParam) {
    return null;
  }

  // Scala verticale dinamica: centrata sulla finestra operativa 10.0..16.5 V, si adatta se fuori
  const samplePointsCv: number[] = [];
  for (const key of availableKeys) {
    const p = paramsByKey.get(key)!;
    samplePointsCv.push(getParamDraftValue(p, drafts));
  }
  if (liveBattV !== null && Number.isFinite(liveBattV)) {
    samplePointsCv.push(Math.round(liveBattV * 100));
  }
  const rawMin = Math.min(...samplePointsCv, 1050);
  const rawMax = Math.max(...samplePointsCv, 1600);
  const scaleMinCv = Math.floor((rawMin - 50) / 50) * 50;
  const scaleMaxCv = Math.ceil((rawMax + 50) / 50) * 50;
  const scaleSpan = Math.max(200, scaleMaxCv - scaleMinCv);

  const cvToY = (cv: number): number => {
    const ratio = (scaleMaxCv - clamp(cv, scaleMinCv, scaleMaxCv)) / scaleSpan;
    return PAD_TOP + ratio * TRACK_H;
  };

  // Pin e layout callout senza sovrapposizioni
  const pinsRaw: Omit<RulerPin, 'calloutY'>[] = availableKeys.map((key) => {
    const param = paramsByKey.get(key)!;
    const valueCv = getParamDraftValue(param, drafts);
    const currentCv = param.current;
    const rel = evaluateParamRelevance(param, paramsByKey, drafts, settingsValues);
    return {
      key,
      param,
      valueCv,
      currentCv,
      dirty: currentCv !== null && valueCv !== currentCv,
      trueY: cvToY(valueCv),
      accent: RULER_META[key].accentVar,
      relevant: rel.relevant,
    };
  });

  // Ordina dall'alto (tensione alta -> trueY minore) verso il basso
  pinsRaw.sort((a, b) => a.trueY - b.trueY);

  const calloutYs: number[] = pinsRaw.map((p) => p.trueY);
  for (let i = 1; i < calloutYs.length; i++) {
    if (calloutYs[i] - calloutYs[i - 1] < MIN_CALLOUT_GAP) {
      calloutYs[i] = calloutYs[i - 1] + MIN_CALLOUT_GAP;
    }
  }
  const maxAllowedY = RULER_H - PAD_BOT;
  if (calloutYs.length > 0 && calloutYs[calloutYs.length - 1] > maxAllowedY) {
    calloutYs[calloutYs.length - 1] = maxAllowedY;
    for (let i = calloutYs.length - 2; i >= 0; i--) {
      if (calloutYs[i + 1] - calloutYs[i] < MIN_CALLOUT_GAP) {
        calloutYs[i] = calloutYs[i + 1] - MIN_CALLOUT_GAP;
      }
    }
  }

  const pins: RulerPin[] = pinsRaw.map((p, idx) => ({
    ...p,
    calloutY: clamp(calloutYs[idx], PAD_TOP, RULER_H - PAD_BOT),
  }));

  // Tacche graduate (ogni 0.10 V se span <= 9 V, altrimenti ogni 0.50 V)
  const stepTickCv = scaleSpan <= 900 ? 10 : 50;
  const ticks: Array<{ cv: number; y: number; level: 'major' | 'medium' | 'minor' }> = [];
  for (let cv = scaleMinCv; cv <= scaleMaxCv; cv += stepTickCv) {
    const isMajor = cv % 100 === 0;
    const isMedium = !isMajor && cv % 50 === 0;
    ticks.push({
      cv,
      y: cvToY(cv),
      level: isMajor ? 'major' : isMedium ? 'medium' : 'minor',
    });
  }

  // Valori delle soglie chiave per le bande semantiche sul binario
  const valOf = (key: RulerVoltageKey): number | null => {
    const p = paramsByKey.get(key);
    return p ? getParamDraftValue(p, drafts) : null;
  };
  const cutoffCv = valOf('cutoff_voltage');
  const reconnectCv = valOf('reconnect_voltage');
  const floatCv = valOf('float_voltage');
  const chargeCv = valOf('charge_voltage');
  const overCv = valOf('overvoltage');

  const activeBounds = computeEffectiveBounds(activeParam, limits, paramsByKey, drafts);
  const effBarTop = cvToY(activeBounds.max);
  const effBarBot = cvToY(activeBounds.min);

  const liveBattCv = liveBattV !== null ? Math.round(liveBattV * 100) : null;
  const liveY = liveBattCv !== null ? cvToY(liveBattCv) : null;
  const marginAboveCutoffV =
    liveBattV !== null && cutoffCv !== null ? liveBattV - cutoffCv / 100 : null;

  const activeRel = evaluateParamRelevance(activeParam, paramsByKey, drafts, settingsValues);
  const reqRole = requiredRoleForClass(activeParam.class);
  const canEdit = hasRequiredRole(reqRole);
  const activeDirty = activeParam.current !== null && activeDraft !== activeParam.current;
  const deltaCv = activeParam.current !== null ? activeDraft - activeParam.current : 0;
  const activeAccent = RULER_META[activeKey].accentVar;

  const applyNewValue = (nextCv: number) => {
    if (!canEdit) return;
    const clamped = clamp(Math.round(nextCv), activeBounds.min, activeBounds.max);
    onChangeDraft(activeKey, clamped);
  };

  const commitTextInput = () => {
    const parsed = parseVoltInputToCv(voltText);
    if (parsed === null) {
      setVoltText((activeDraft / 100).toFixed(2));
      return;
    }
    applyNewValue(parsed);
  };

  return (
    <div class={styles.bench}>
      {/* Colonna sinistra: Righello fisico calibrato */}
      <div class={styles.rulerColumn}>
        <div class={styles.rulerHeader}>
          <div>
            <div class="label-tech">RIGHELLO CALIBRATO · SOGLIE IN VOLT</div>
            <div class="tnum" style={{ fontSize: '0.72rem', color: 'var(--ink-muted)', marginTop: '2px' }}>
              Scala {(scaleMinCv / 100).toFixed(1)}–{(scaleMaxCv / 100).toFixed(1)} V · 6 soglie
            </div>
          </div>
          <div class={styles.liveReadout}>
            <span class={`${styles.liveVolt} ${stale ? styles.liveVoltStale : ''} tnum`}>
              {liveBattV !== null ? `Batt ${fmtV(liveBattV)}` : 'Batt —'}
            </span>
            {marginAboveCutoffV !== null && (
              <span
                class={`${styles.liveMargin} tnum`}
                style={{
                  color:
                    marginAboveCutoffV <= 0.4
                      ? 'var(--risk-critical)'
                      : marginAboveCutoffV <= 0.8
                        ? 'var(--risk-caution)'
                        : 'var(--ink-secondary)',
                }}
              >
                {marginAboveCutoffV >= 0 ? `+${marginAboveCutoffV.toFixed(2)} V` : `${marginAboveCutoffV.toFixed(2)} V`} su stacco
              </span>
            )}
          </div>
        </div>

        <div class={styles.rulerStage} style={{ height: `${RULER_H}px` }}>
          {/* Asse graduato in V */}
          <div class={styles.axisCol} aria-hidden="true">
            {ticks.map((t) => (
              <div key={t.cv} class={styles.tickRow} style={{ top: `${t.y}px` }}>
                {t.level === 'major' && (
                  <span class={`${styles.tickLabel} tnum`}>{(t.cv / 100).toFixed(0)}V</span>
                )}
                <span
                  class={
                    t.level === 'major'
                      ? styles.tickMarkMajor
                      : t.level === 'medium'
                        ? styles.tickMarkMedium
                        : styles.tickMarkMinor
                  }
                />
              </div>
            ))}
          </div>

          {/* Binario zone + barra limiti effettivi + ago batteria live */}
          <div class={styles.railCol}>
            {cutoffCv !== null && (
              <div
                class={styles.zoneBand}
                style={{
                  top: `${cvToY(cutoffCv)}px`,
                  height: `${Math.max(0, RULER_H - PAD_BOT - cvToY(cutoffCv))}px`,
                  background: 'rgba(239, 68, 68, 0.22)',
                }}
                title="Zona sotto lo stacco (uscita LOAD spenta)"
              />
            )}
            {cutoffCv !== null && reconnectCv !== null && reconnectCv > cutoffCv && (
              <div
                class={styles.zoneBand}
                style={{
                  top: `${cvToY(reconnectCv)}px`,
                  height: `${Math.max(0, cvToY(cutoffCv) - cvToY(reconnectCv))}px`,
                  background: 'rgba(245, 158, 11, 0.16)',
                }}
                title="Banda isteresi stacco → riaggancio"
              />
            )}
            {floatCv !== null && chargeCv !== null && chargeCv >= floatCv && (
              <div
                class={styles.zoneBand}
                style={{
                  top: `${cvToY(chargeCv)}px`,
                  height: `${Math.max(2, cvToY(floatCv) - cvToY(chargeCv))}px`,
                  background: 'rgba(56, 189, 248, 0.20)',
                }}
                title="Finestra regolazione mantenimento → carica"
              />
            )}
            {overCv !== null && (
              <div
                class={styles.zoneBand}
                style={{
                  top: `${PAD_TOP}px`,
                  height: `${Math.max(0, cvToY(overCv) - PAD_TOP)}px`,
                  background: 'rgba(251, 113, 133, 0.20)',
                }}
                title="Zona protezione sovratensione"
              />
            )}

            {/* Barra limiti effettivi del parametro selezionato */}
            <div
              class={styles.effRangeBar}
              style={{
                top: `${Math.min(effBarTop, effBarBot)}px`,
                height: `${Math.max(4, Math.abs(effBarBot - effBarTop))}px`,
                background: activeAccent,
              }}
              title={`Intervallo ammesso: ${fmtCv(activeBounds.min)} .. ${fmtCv(activeBounds.max)}`}
            />

            {/* Pin sul binario per ogni soglia */}
            {pins.map((p) => (
              <div
                key={p.key}
                class={styles.railPinTick}
                style={{
                  top: `${p.trueY}px`,
                  background: p.accent,
                  opacity: p.key === activeKey ? 1 : p.relevant ? 0.8 : 0.45,
                }}
                onClick={() => onSelectKey(p.key)}
              >
                <span class={styles.railPinDot} style={{ background: p.accent }} />
              </div>
            ))}

            {/* Linea batteria live */}
            {liveY !== null && liveBattV !== null && (
              <div
                class={`${styles.liveLine} ${stale ? styles.liveLineStale : ''}`}
                style={{ top: `${liveY}px` }}
              >
                <span class={`${styles.liveLineTag} tnum`} title={stale ? 'Lettura stale' : 'Batteria live'}>
                  {liveBattV.toFixed(2)}V
                </span>
              </div>
            )}
          </div>

          {/* Linee di raccordo SVG tra tacca esatta sul binario e callout anti-collisione */}
          <svg
            class={styles.connectorsSvg}
            width="24"
            height={RULER_H}
            viewBox={`0 0 24 ${RULER_H}`}
            aria-hidden="true"
          >
            {pins.map((p) => {
              const selected = p.key === activeKey;
              return (
                <path
                  key={p.key}
                  d={`M 0 ${p.trueY} L 8 ${p.trueY} L 16 ${p.calloutY} L 24 ${p.calloutY}`}
                  fill="none"
                  stroke={p.accent}
                  strokeWidth={selected ? 2 : 1}
                  strokeOpacity={selected ? 1 : 0.55}
                />
              );
            })}
          </svg>

          {/* Callout selezionabili senza sovrapposizioni */}
          <div class={styles.calloutsCol}>
            {pins.map((p) => {
              const selected = p.key === activeKey;
              return (
                <button
                  key={p.key}
                  type="button"
                  class={`${styles.calloutBtn} ${selected ? styles.calloutSelected : ''} ${p.dirty ? styles.calloutDirty : ''}`}
                  style={{
                    top: `${p.calloutY}px`,
                    '--pin-accent': p.accent,
                    opacity: p.relevant || selected ? 1 : 0.62,
                  }}
                  onClick={() => onSelectKey(p.key)}
                  aria-pressed={selected}
                >
                  <span class={styles.calloutLeft}>
                    <span class={styles.calloutName}>
                      {RULER_META[p.key].shortLabel}
                      {!p.relevant ? ' (ign.)' : ''}
                    </span>
                    <span class={`${styles.calloutSub} mono`}>{RULER_META[p.key].roleSummary}</span>
                  </span>
                  <span class={styles.calloutRight}>
                    {p.dirty && <span class={styles.dirtyMark} title="Modificata in bozza" />}
                    <span class={`${styles.calloutVolt} tnum`}>{fmtCv(p.valueCv)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div class={styles.legendStrip}>
          <span class={styles.legendItem}>
            <span class={styles.legendSwatch} style={{ background: 'var(--risk-critical)' }} />
            Stacco LOAD
          </span>
          <span class={styles.legendItem}>
            <span class={styles.legendSwatch} style={{ background: 'var(--risk-caution)' }} />
            Isteresi riaggancio
          </span>
          <span class={styles.legendItem}>
            <span class={styles.legendSwatch} style={{ background: 'var(--energy-absorb)' }} />
            Carica / Float
          </span>
          <span class={styles.legendItem}>
            <span class={styles.legendSwatch} style={{ background: activeAccent }} />
            Limiti {RULER_META[activeKey].shortLabel}
          </span>
        </div>
      </div>

      {/* Colonna destra: Selettore rapido + Taratura di precisione (vernier) */}
      <div class={styles.inspectorColumn}>
        <div class={styles.quickTabs} role="group" aria-label="Soglie in volt">
          {RULER_VOLTAGE_KEYS.map((key) => {
            const p = paramsByKey.get(key);
            if (!p) return null;
            const val = getParamDraftValue(p, drafts);
            const dirty = p.current !== null && val !== p.current;
            const selected = key === activeKey;
            return (
              <button
                key={key}
                type="button"
                class={`${styles.quickTab} ${selected ? styles.quickTabActive : ''}`}
                style={{ '--tab-accent': RULER_META[key].accentVar }}
                onClick={() => onSelectKey(key)}
              >
                <span class={styles.quickTabLabel}>
                  {RULER_META[key].shortLabel} {dirty ? '•' : ''}
                </span>
                <span class={`${styles.quickTabVal} tnum`}>{fmtCv(val)}</span>
              </button>
            );
          })}
        </div>

        <div
          class={styles.vernierPanel}
          style={{ '--sel-accent': activeAccent }}
        >
          <div class={styles.vernierTop}>
            <div>
              <div class={`${styles.vernierCode} mono`}>
                {activeParam.key} · REGISTRO D0 {RULER_META[activeKey].codeHex}
              </div>
              <h2 class={styles.vernierTitle}>{activeParam.label.it}</h2>
            </div>
            <div class={styles.badgesRow}>
              <span
                class={styles.riskBadge}
                style={{
                  color: riskColorVar(activeParam.class),
                  borderColor: riskColorVar(activeParam.class),
                }}
              >
                {riskLabel(activeParam.class)}
              </span>
              {!canEdit && (
                <span class={styles.lockBadge}>Richiede {reqRole}</span>
              )}
            </div>
          </div>

          {!activeRel.relevant && activeRel.reason && (
            <div class={styles.ignoredBanner}>
              <strong>Parametro attualmente ignorato:</strong> {activeRel.reason}.
            </div>
          )}

          {activeKey === 'cutoff_voltage' && (
            <div class={styles.interlockBanner}>
              <strong>Interblocco di sito (`link_power=load`):</strong> router 4G ed Elfin sono alimentati
              dall'uscita LOAD. Alzare lo stacco sopra {fmtCv(activeParam.current)} può togliere
              alimentazione al collegamento remoto ed è rifiutato dal backend finché il cablaggio non cambia.
            </div>
          )}

          <div class={styles.readoutGrid}>
            <div>
              <div class="label-tech">VALORE IN TARATURA</div>
              <div class={`${styles.monumentVolt} tnum`}>{fmtCv(activeDraft)}</div>
            </div>
            <div class={styles.deltaMeta}>
              <span class="tnum" style={{ color: 'var(--ink-secondary)' }}>
                Attuale B2: {fmtCv(activeParam.current)}
              </span>
              <span class={`${deltaCv !== 0 ? styles.deltaPositive : styles.deltaNeutral} tnum`}>
                {deltaCv === 0
                  ? 'Nessuna variazione'
                  : `Delta ${deltaCv > 0 ? '+' : ''}${(deltaCv / 100).toFixed(2)} V`}
              </span>
            </div>
          </div>

          <div class={styles.controlsBlock}>
            <div class={styles.stepRow}>
              <button
                type="button"
                class={styles.stepBtn}
                disabled={!canEdit || activeDraft <= activeBounds.min}
                onClick={() => applyNewValue(activeDraft - 10)}
              >
                −0.10 V
              </button>
              <button
                type="button"
                class={styles.stepBtn}
                disabled={!canEdit || activeDraft <= activeBounds.min}
                onClick={() => applyNewValue(activeDraft - 1)}
              >
                −0.01 V
              </button>
              <button
                type="button"
                class={styles.stepBtn}
                disabled={!canEdit || activeDraft >= activeBounds.max}
                onClick={() => applyNewValue(activeDraft + 1)}
              >
                +0.01 V
              </button>
              <button
                type="button"
                class={styles.stepBtn}
                disabled={!canEdit || activeDraft >= activeBounds.max}
                onClick={() => applyNewValue(activeDraft + 10)}
              >
                +0.10 V
              </button>
            </div>

            <div class={styles.sliderWrap}>
              <input
                type="range"
                class={styles.rangeInput}
                min={activeBounds.min}
                max={activeBounds.max}
                step={activeParam.step || 1}
                value={clamp(activeDraft, activeBounds.min, activeBounds.max)}
                disabled={!canEdit || activeBounds.max <= activeBounds.min}
                aria-label={`Regola ${activeParam.label.it}`}
                onInput={(e) => {
                  const val = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(val)) applyNewValue(val);
                }}
              />
              <div class={`${styles.rangeLabels} tnum`}>
                <span>Min eff. {fmtCv(activeBounds.min)}</span>
                <span>Max eff. {fmtCv(activeBounds.max)}</span>
              </div>
            </div>

            <div class={styles.directRow}>
              <div class={styles.directInputWrap}>
                <label class="label-tech" for={`volt-input-${activeKey}`}>
                  VALORE ESATTO
                </label>
                <input
                  id={`volt-input-${activeKey}`}
                  type="number"
                  step="0.01"
                  min={(activeBounds.min / 100).toFixed(2)}
                  max={(activeBounds.max / 100).toFixed(2)}
                  class={`${styles.directInput} tnum`}
                  value={voltText}
                  disabled={!canEdit}
                  onInput={(e) => setVoltText((e.target as HTMLInputElement).value)}
                  onBlur={commitTextInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitTextInput();
                    }
                  }}
                />
                <span class="mono" style={{ color: 'var(--ink-muted)', fontSize: '0.82rem' }}>
                  V
                </span>
              </div>

              {activeDirty && (
                <button
                  type="button"
                  class={styles.resetBtn}
                  onClick={() => onResetDraft(activeKey)}
                >
                  Ripristina ({fmtCv(activeParam.current)})
                </button>
              )}
            </div>

            {!canEdit && (
              <div class={styles.readOnlyHint}>
                Sola lettura: questa soglia ha classe <strong>{riskLabel(activeParam.class)}</strong> e
                richiede il ruolo <strong>{reqRole}</strong>.
              </div>
            )}
          </div>

          <div class={styles.noteBlock}>
            {activeBounds.dynamicHint && (
              <p class={styles.hintText}>• Vincolo attivo: {activeBounds.dynamicHint}</p>
            )}
            {activeParam.note && <p class={styles.hintText}>• {activeParam.note}</p>}
            <p class={`${styles.hintText} tnum`}>
              • Valore intero inviato all'API: <span class="mono">{activeDraft} cV</span> (scala protocollo{' '}
              {fmtCv(activeParam.min)} – {fmtCv(activeParam.max)})
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
