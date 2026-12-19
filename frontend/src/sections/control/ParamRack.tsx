import { useEffect, useState } from 'preact/hooks';
import type { DeviceLimits, DeviceParamSchema, SettingsValuesDecoded } from '@/core/api/types';
import { hasRequiredRole } from '@/core/auth/store';
import { fmtHhmm, fmtParamValue, riskColorVar, riskLabel } from '@/core/format';
import {
  computeEffectiveBounds,
  evaluateParamRelevance,
  getParamDraftValue,
  isValidHhmm,
  parseAmpInputToCa,
  parseVoltInputToCv,
  requiredRoleForClass,
  RULER_VOLTAGE_KEYS,
} from './controlMeta';
import styles from './ParamRack.module.css';

interface ParamRackProps {
  params: DeviceParamSchema[];
  paramsByKey: Map<string, DeviceParamSchema>;
  limits?: DeviceLimits;
  settingsValues?: SettingsValuesDecoded | null;
  drafts: Record<string, number>;
  onChangeDraft: (key: string, value: number) => void;
  onResetDraft: (key: string) => void;
}

function clamp(n: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.max(lo, Math.min(hi, n));
}

const GROUP_BASE_KEYS = new Set(['battery_type', 'output_mode', 'max_charge_current']);
const GROUP_SCHEDULE_KEYS = new Set([
  'schedule_flags',
  'slot1_on',
  'slot1_off',
  'slot2_on',
  'slot2_off',
]);
const GROUP_DUSK_KEYS = new Set(['dusk_on_voltage', 'dusk_off_voltage', 'delay_on', 'delay_off']);
const RULER_SET = new Set<string>(RULER_VOLTAGE_KEYS);

function CaControl({
  param,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  param: DeviceParamSchema;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (val: number) => void;
}) {
  const [text, setText] = useState((value / 100).toFixed(2));
  useEffect(() => {
    setText((value / 100).toFixed(2));
  }, [value]);

  const apply = (next: number) => {
    onChange(clamp(Math.round(next), min, max));
  };

  const commit = () => {
    const parsed = parseAmpInputToCa(text);
    if (parsed === null) {
      setText((value / 100).toFixed(2));
      return;
    }
    apply(parsed);
  };

  return (
    <>
      <div class={styles.stepperRow}>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 500)}>
          −5 A
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 100)}>
          −1 A
        </button>
        <input
          type="number"
          step="0.5"
          min={(min / 100).toFixed(2)}
          max={(max / 100).toFixed(2)}
          class={`${styles.numInput} tnum`}
          value={text}
          disabled={disabled}
          aria-label={param.label.it}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 100)}>
          +1 A
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 500)}>
          +5 A
        </button>
      </div>
      <input
        type="range"
        class={styles.sliderInput}
        min={min}
        max={max}
        step={param.step || 10}
        value={clamp(value, min, max)}
        disabled={disabled || max <= min}
        aria-label={`Cursore ${param.label.it}`}
        onInput={(e) => {
          const n = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(n)) apply(n);
        }}
      />
      <div class={`${styles.boundsLine} tnum`}>
        <span>Min {(min / 100).toFixed(2)} A</span>
        <span>Max eff. {(max / 100).toFixed(2)} A</span>
      </div>
    </>
  );
}

function IntControl({
  param,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  param: DeviceParamSchema;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (val: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const apply = (next: number) => {
    onChange(clamp(Math.round(next), min, max));
  };

  const commit = () => {
    const n = Number(text.trim());
    if (!Number.isFinite(n)) {
      setText(String(value));
      return;
    }
    apply(n);
  };

  return (
    <>
      <div class={styles.stepperRow}>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 5)}>
          −5
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 1)}>
          −1
        </button>
        <input
          type="number"
          step={param.step || 1}
          min={min}
          max={max}
          class={`${styles.numInput} tnum`}
          value={text}
          disabled={disabled}
          aria-label={param.label.it}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        <span class="mono" style={{ fontSize: '0.8rem', color: 'var(--ink-muted)' }}>
          {param.unit}
        </span>
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 1)}>
          +1
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 5)}>
          +5
        </button>
      </div>
      <div class={`${styles.boundsLine} tnum`}>
        <span>Min {min} {param.unit}</span>
        <span>Max {max} {param.unit}</span>
      </div>
    </>
  );
}

function CvFallbackControl({
  param,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  param: DeviceParamSchema;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (val: number) => void;
}) {
  const [text, setText] = useState((value / 100).toFixed(2));
  useEffect(() => {
    setText((value / 100).toFixed(2));
  }, [value]);

  const apply = (next: number) => {
    onChange(clamp(Math.round(next), min, max));
  };

  const commit = () => {
    const parsed = parseVoltInputToCv(text);
    if (parsed === null) {
      setText((value / 100).toFixed(2));
      return;
    }
    apply(parsed);
  };

  return (
    <>
      <div class={styles.stepperRow}>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 10)}>
          −0.10V
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value <= min} onClick={() => apply(value - 1)}>
          −0.01V
        </button>
        <input
          type="number"
          step="0.01"
          min={(min / 100).toFixed(2)}
          max={(max / 100).toFixed(2)}
          class={`${styles.numInput} tnum`}
          value={text}
          disabled={disabled}
          aria-label={param.label.it}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 1)}>
          +0.01V
        </button>
        <button type="button" class={styles.stepBtn} disabled={disabled || value >= max} onClick={() => apply(value + 10)}>
          +0.10V
        </button>
      </div>
      <div class={`${styles.boundsLine} tnum`}>
        <span>Min {(min / 100).toFixed(2)} V</span>
        <span>Max {(max / 100).toFixed(2)} V</span>
      </div>
    </>
  );
}

function HhmmControl({
  param,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  param: DeviceParamSchema;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (val: number) => void;
}) {
  const safeVal = isValidHhmm(value) ? value : 0;
  const hhStr = fmtHhmm(safeVal);
  const hour = Math.floor(safeVal / 100);
  const minute = safeVal % 100;

  const setHm = (h: number, m: number) => {
    const nh = ((h % 24) + 24) % 24;
    const nm = ((m % 60) + 60) % 60;
    const encoded = nh * 100 + nm;
    if (encoded >= min && encoded <= max && isValidHhmm(encoded)) {
      onChange(encoded);
    }
  };

  return (
    <div class={styles.stepperRow}>
      <input
        type="time"
        class={`${styles.timeInput} tnum`}
        value={hhStr}
        disabled={disabled}
        aria-label={param.label.it}
        onChange={(e) => {
          const str = (e.target as HTMLInputElement).value;
          const parts = str.split(':');
          if (parts.length !== 2) return;
          const h = Number(parts[0]);
          const m = Number(parts[1]);
          if (Number.isInteger(h) && Number.isInteger(m)) {
            setHm(h, m);
          }
        }}
      />
      <button type="button" class={styles.stepBtn} disabled={disabled} onClick={() => setHm(hour, minute - 15)}>
        −15m
      </button>
      <button type="button" class={styles.stepBtn} disabled={disabled} onClick={() => setHm(hour, minute + 15)}>
        +15m
      </button>
      <button type="button" class={styles.stepBtn} disabled={disabled} onClick={() => setHm(hour - 1, minute)}>
        −1h
      </button>
      <button type="button" class={styles.stepBtn} disabled={disabled} onClick={() => setHm(hour + 1, minute)}>
        +1h
      </button>
    </div>
  );
}

export function ParamRack({
  params,
  paramsByKey,
  limits,
  settingsValues,
  drafts,
  onChangeDraft,
  onResetDraft,
}: ParamRackProps) {
  const otherParams = params.filter((p) => !RULER_SET.has(p.key));

  const baseGroup = otherParams.filter((p) => GROUP_BASE_KEYS.has(p.key));
  const scheduleGroup = otherParams.filter((p) => GROUP_SCHEDULE_KEYS.has(p.key));
  const duskGroup = otherParams.filter((p) => GROUP_DUSK_KEYS.has(p.key));
  const extraGroup = otherParams.filter(
    (p) => !GROUP_BASE_KEYS.has(p.key) && !GROUP_SCHEDULE_KEYS.has(p.key) && !GROUP_DUSK_KEYS.has(p.key),
  );

  const outputModeParam = paramsByKey.get('output_mode');
  const effectiveOutputMode = outputModeParam
    ? getParamDraftValue(outputModeParam, drafts)
    : typeof settingsValues?.output_mode === 'number'
      ? settingsValues.output_mode
      : null;

  const groups: Array<{
    id: string;
    title: string;
    items: DeviceParamSchema[];
    statusText?: string;
    ignoredGroup?: boolean;
  }> = [
    {
      id: 'base',
      title: 'Impianto, uscita DC e limite corrente',
      items: baseGroup,
    },
    {
      id: 'schedule',
      title: 'Fasce orarie uscita DC',
      items: scheduleGroup,
      statusText:
        effectiveOutputMode === 2
          ? 'ATTIVE (modalità A orario)'
          : 'IGNORATE (attive solo con Modalità = A orario)',
      ignoredGroup: effectiveOutputMode !== null && effectiveOutputMode !== 2,
    },
    {
      id: 'dusk',
      title: 'Controllo crepuscolare pannello',
      items: duskGroup,
      statusText:
        effectiveOutputMode === 3
          ? 'ATTIVO (modalità Crepuscolare)'
          : 'IGNORATO (attivo solo con Modalità = Crepuscolare)',
      ignoredGroup: effectiveOutputMode !== null && effectiveOutputMode !== 3,
    },
  ];

  if (extraGroup.length > 0) {
    groups.push({
      id: 'extra',
      title: 'Altri parametri dallo schema',
      items: extraGroup,
    });
  }

  return (
    <div class={styles.rackContainer}>
      {groups.map((grp) => {
        if (grp.items.length === 0) return null;
        return (
          <section key={grp.id} class={styles.groupSection}>
            <div class={styles.groupHeader}>
              <h3 class={styles.groupTitle}>{grp.title}</h3>
              {grp.statusText && (
                <span
                  class={`${styles.groupStatus} ${grp.ignoredGroup ? styles.groupStatusIgnored : ''}`}
                >
                  {grp.statusText}
                </span>
              )}
            </div>

            <div class={styles.paramList}>
              {grp.items.map((param) => {
                const draftVal = getParamDraftValue(param, drafts);
                const dirty = param.current !== null && draftVal !== param.current;
                const reqRole = requiredRoleForClass(param.class);
                const canEdit = hasRequiredRole(reqRole);
                const rel = evaluateParamRelevance(param, paramsByKey, drafts, settingsValues);
                const bounds = computeEffectiveBounds(param, limits, paramsByKey, drafts);
                const accent = riskColorVar(param.class);

                return (
                  <div
                    key={param.key}
                    class={`${styles.paramRow} ${dirty ? styles.paramRowDirty : ''} ${!rel.relevant ? styles.paramRowIgnored : ''}`}
                    style={{ '--param-accent': accent }}
                  >
                    <div class={styles.paramMeta}>
                      <div class={styles.paramTopLine}>
                        <span class={styles.paramLabel}>{param.label.it}</span>
                        <span class={`${styles.paramKey} mono`}>
                          {param.key} · 0x{param.code.toString(16).toUpperCase().padStart(2, '0')}
                        </span>
                      </div>
                      <div class={styles.tagRow}>
                        <span class={styles.pill} style={{ color: accent, borderColor: accent }}>
                          {riskLabel(param.class)}
                        </span>
                        {!canEdit && (
                          <span class={`${styles.pill} ${styles.pillLock}`}>
                            Richiede {reqRole}
                          </span>
                        )}
                        {!rel.relevant && (
                          <span class={`${styles.pill} ${styles.pillIgnored}`}>
                            Ignorato
                          </span>
                        )}
                      </div>
                      {!rel.relevant && rel.reason && (
                        <p class={styles.ignoredNote}>{rel.reason}</p>
                      )}
                      {param.note && <p class={styles.paramNote}>{param.note}</p>}
                      {param.key === 'output_mode' && (
                        <p class={styles.paramNote}>
                          Interblocco sito (`link_power=load`): cambiare modalità uscita è bloccato finché
                          router ed Elfin sono alimentati su LOAD.
                        </p>
                      )}
                    </div>

                    <div class={styles.paramControlCol}>
                      <div class={styles.valueLine}>
                        <span class={`${styles.currentReadout} tnum`}>
                          {fmtParamValue(draftVal, param.kind, param.unit, param.values)}
                        </span>
                        <div class={styles.diffMeta}>
                          {dirty ? (
                            <>
                              <span class={`${styles.draftArrow} tnum`}>
                                B2: {fmtParamValue(param.current, param.kind, param.unit, param.values)} →{' '}
                                {fmtParamValue(draftVal, param.kind, param.unit, param.values)}
                              </span>
                              <button
                                type="button"
                                class={styles.inlineReset}
                                onClick={() => onResetDraft(param.key)}
                              >
                                Annulla
                              </button>
                            </>
                          ) : (
                            <span>Invariato rispetto a B2</span>
                          )}
                        </div>
                      </div>

                      {param.kind === 'enum' && (
                        <div class={styles.enumGrid} role="group" aria-label={param.label.it}>
                          {param.values.map((opt) => {
                            const selected = draftVal === opt.value;
                            const outOfRange = opt.value < bounds.min || opt.value > bounds.max;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                class={`${styles.enumBtn} ${selected ? styles.enumBtnActive : ''}`}
                                disabled={!canEdit || outOfRange}
                                onClick={() => onChangeDraft(param.key, opt.value)}
                              >
                                <span>{opt.label.it}</span>
                                <span class={`${styles.enumCode} mono`}>{opt.value}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {param.kind === 'flags' && (
                        <div class={styles.flagsRow} role="group" aria-label={param.label.it}>
                          {param.values.map((opt) => {
                            const active = (draftVal & opt.value) !== 0;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                class={`${styles.flagBtn} ${active ? styles.flagBtnActive : ''}`}
                                disabled={!canEdit}
                                aria-pressed={active}
                                onClick={() => {
                                  const next = clamp(draftVal ^ opt.value, bounds.min, bounds.max);
                                  onChangeDraft(param.key, next);
                                }}
                              >
                                <span class={styles.flagCheck}>{active ? '✓' : ''}</span>
                                <span>{opt.label.it}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {param.kind === 'ca' && (
                        <CaControl
                          param={param}
                          value={draftVal}
                          min={bounds.min}
                          max={bounds.max}
                          disabled={!canEdit}
                          onChange={(val) => onChangeDraft(param.key, val)}
                        />
                      )}

                      {param.kind === 'int' && (
                        <IntControl
                          param={param}
                          value={draftVal}
                          min={bounds.min}
                          max={bounds.max}
                          disabled={!canEdit}
                          onChange={(val) => onChangeDraft(param.key, val)}
                        />
                      )}

                      {param.kind === 'hhmm' && (
                        <HhmmControl
                          param={param}
                          value={draftVal}
                          min={bounds.min}
                          max={bounds.max}
                          disabled={!canEdit}
                          onChange={(val) => onChangeDraft(param.key, val)}
                        />
                      )}

                      {param.kind === 'cv' && (
                        <CvFallbackControl
                          param={param}
                          value={draftVal}
                          min={bounds.min}
                          max={bounds.max}
                          disabled={!canEdit}
                          onChange={(val) => onChangeDraft(param.key, val)}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
