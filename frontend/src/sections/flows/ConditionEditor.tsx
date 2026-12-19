import {
  OP_OPTIONS,
  PHASE_OPTIONS,
  SERIES_META,
  STATUS_BYTE_BITS,
  formatConditionSummary,
  type Condition,
  type Op,
  type Phase,
  type Series,
  type StatusByte,
  type Trigger,
} from './flowsHelpers';
import styles from './ConditionEditor.module.css';

interface ConditionEditorProps {
  condition: Condition;
  disabled?: boolean;
  onChange: (next: Condition) => void;
}

export function ConditionEditor({ condition, disabled, onChange }: ConditionEditorProps) {
  const handleTypeChange = (nextType: Condition['type']) => {
    if (nextType === condition.type) return;
    switch (nextType) {
      case 'series':
        onChange({ type: 'series', series: 'batt_v', op: '>=', value: 12.2 });
        break;
      case 'phase':
        onChange({ type: 'phase', phases: ['bulk', 'absorb', 'float'] });
        break;
      case 'bit':
        onChange({ type: 'bit', byte: 'alarms', bit: 1, set: false });
        break;
      case 'hours':
        onChange({ type: 'hours', from: 8, to: 18 });
        break;
    }
  };

  return (
    <div class={styles.box}>
      <div class={styles.field}>
        <label class={styles.fieldLabel}>Tipo condizione</label>
        <select
          class={styles.select}
          value={condition.type}
          disabled={disabled}
          onChange={(e) => handleTypeChange((e.target as HTMLSelectElement).value as Condition['type'])}
        >
          <option value="series">Serie numerica (V / A / °C)</option>
          <option value="phase">Fase MPPT</option>
          <option value="bit">Bit di stato (B3)</option>
          <option value="hours">Fascia oraria locale</option>
        </select>
      </div>

      {condition.type === 'series' && (
        <div class={`${styles.row} ${styles.row3}`}>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Serie</label>
            <select
              class={styles.select}
              value={condition.series}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...condition, series: (e.target as HTMLSelectElement).value as Series })
              }
            >
              {SERIES_META.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label} ({s.unit})
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Operatore</label>
            <select
              class={`${styles.select} mono`}
              value={condition.op}
              disabled={disabled}
              onChange={(e) => onChange({ ...condition, op: (e.target as HTMLSelectElement).value as Op })}
            >
              {OP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Soglia</label>
            <input
              type="number"
              step="0.1"
              class={`${styles.input} tnum`}
              value={condition.value}
              disabled={disabled}
              onInput={(e) => {
                const v = Number((e.target as HTMLInputElement).value);
                if (Number.isFinite(v)) onChange({ ...condition, value: v });
              }}
            />
          </div>
        </div>
      )}

      {condition.type === 'phase' && (
        <div class={styles.field}>
          <span class={styles.fieldLabel}>Fasi ammesse</span>
          <div class={styles.chipGroup}>
            {PHASE_OPTIONS.map((ph) => {
              const active = condition.phases.includes(ph.value);
              return (
                <button
                  key={ph.value}
                  type="button"
                  disabled={disabled}
                  class={`${styles.chip} ${active ? styles.chipActive : ''}`}
                  onClick={() => {
                    const next = active
                      ? condition.phases.filter((x) => x !== ph.value)
                      : [...condition.phases, ph.value];
                    onChange({ type: 'phase', phases: next });
                  }}
                >
                  {ph.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {condition.type === 'bit' && (
        <div class={`${styles.row} ${styles.row3}`}>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Byte B3</label>
            <select
              class={styles.select}
              value={condition.byte}
              disabled={disabled}
              onChange={(e) =>
                onChange({
                  ...condition,
                  byte: (e.target as HTMLSelectElement).value as StatusByte,
                })
              }
            >
              {(Object.keys(STATUS_BYTE_BITS) as StatusByte[]).map((b) => (
                <option key={b} value={b}>
                  {STATUS_BYTE_BITS[b].label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Bit</label>
            <select
              class={styles.select}
              value={condition.bit}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...condition, bit: Number((e.target as HTMLSelectElement).value) })
              }
            >
              {STATUS_BYTE_BITS[condition.byte].bits.map((b) => (
                <option key={b.bit} value={b.bit}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Stato atteso</label>
            <select
              class={styles.select}
              value={condition.set === false ? '0' : '1'}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...condition, set: (e.target as HTMLSelectElement).value === '1' })
              }
            >
              <option value="1">Attivo (1)</option>
              <option value="0">Spento (0)</option>
            </select>
          </div>
        </div>
      )}

      {condition.type === 'hours' && (
        <div class={`${styles.row} ${styles.row2}`}>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Dalle ore (0–23)</label>
            <input
              type="number"
              min={0}
              max={23}
              class={`${styles.input} tnum`}
              value={condition.from}
              disabled={disabled}
              onInput={(e) => {
                const v = Math.max(0, Math.min(23, Math.round(Number((e.target as HTMLInputElement).value))));
                if (Number.isFinite(v)) onChange({ ...condition, from: v });
              }}
            />
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Alle ore (0–24)</label>
            <input
              type="number"
              min={0}
              max={24}
              class={`${styles.input} tnum`}
              value={condition.to}
              disabled={disabled}
              onInput={(e) => {
                const v = Math.max(0, Math.min(24, Math.round(Number((e.target as HTMLInputElement).value))));
                if (Number.isFinite(v)) onChange({ ...condition, to: v });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

interface ConditionListEditorProps {
  conditions: Condition[];
  disabled?: boolean;
  onChange: (next: Condition[]) => void;
}

export function ConditionListEditor({ conditions, disabled, onChange }: ConditionListEditorProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {conditions.map((cond, idx) => (
        <div key={idx} class={styles.condCard}>
          <div class={styles.condTop}>
            <span class={styles.condSummary}>
              #{idx + 1} · {formatConditionSummary(cond)}
            </span>
            <button
              type="button"
              class={styles.removeBtn}
              disabled={disabled}
              onClick={() => onChange(conditions.filter((_, i) => i !== idx))}
              aria-label={`Rimuovi condizione ${idx + 1}`}
            >
              Rimuovi
            </button>
          </div>
          <ConditionEditor
            condition={cond}
            disabled={disabled}
            onChange={(nextCond) => onChange(conditions.map((c, i) => (i === idx ? nextCond : c)))}
          />
        </div>
      ))}
      {!disabled && (
        <button
          type="button"
          class={styles.chip}
          style={{ alignSelf: 'flex-start' }}
          onClick={() =>
            onChange([...conditions, { type: 'series', series: 'batt_v', op: '>=', value: 12.0 }])
          }
        >
          + Aggiungi condizione
        </button>
      )}
    </div>
  );
}

interface TriggerEditorProps {
  trigger: Trigger;
  disabled?: boolean;
  onChange: (next: Trigger) => void;
}

const CRON_PRESETS: Array<{ label: string; cron: string }> = [
  { label: 'Ogni 15 min', cron: '*/15 * * * *' },
  { label: 'Ogni ora', cron: '0 * * * *' },
  { label: 'Alba 07:00', cron: '0 7 * * *' },
  { label: 'Sera 19:00', cron: '0 19 * * *' },
];

const EVENT_PRESETS = [
  'link.disconnected',
  'link.connected',
  'settings.external',
  'action.failed',
  'link.*',
  'action.*',
];

export function TriggerEditor({ trigger, disabled, onChange }: TriggerEditorProps) {
  const switchType = (nextType: Trigger['type']) => {
    if (nextType === trigger.type) return;
    switch (nextType) {
      case 'threshold':
        onChange({ type: 'threshold', series: 'batt_v', op: '<', value: 12.0, reset: 12.4, for_s: 300 });
        break;
      case 'bit':
        onChange({ type: 'bit', byte: 'alarms', bit: 1, set: true, for_s: 30 });
        break;
      case 'phase':
        onChange({ type: 'phase', from: null, to: 'float' });
        break;
      case 'no_data':
        onChange({ type: 'no_data', for_s: 900 });
        break;
      case 'cron':
        onChange({ type: 'cron', cron: '0 * * * *' });
        break;
      case 'event':
        onChange({ type: 'event', name: 'link.disconnected' });
        break;
    }
  };

  return (
    <div class={styles.box}>
      <div class={styles.field}>
        <label class={styles.fieldLabel}>Tipo di trigger</label>
        <select
          class={styles.select}
          value={trigger.type}
          disabled={disabled}
          onChange={(e) => switchType((e.target as HTMLSelectElement).value as Trigger['type'])}
        >
          <option value="threshold">Soglia su serie (con isteresi e permanenza)</option>
          <option value="bit">Bit di stato B3 (allarmi / carica / uscite)</option>
          <option value="phase">Cambio di fase MPPT</option>
          <option value="no_data">Assenza di campioni (no_data)</option>
          <option value="cron">Pianificazione Cron (fuso Europe/Rome)</option>
          <option value="event">Evento di sistema (link / settings / action)</option>
        </select>
      </div>

      {trigger.type === 'threshold' && (
        <>
          <div class={`${styles.row} ${styles.row3}`}>
            <div class={styles.field}>
              <label class={styles.fieldLabel}>Serie</label>
              <select
                class={styles.select}
                value={trigger.series}
                disabled={disabled}
                onChange={(e) =>
                  onChange({ ...trigger, series: (e.target as HTMLSelectElement).value as Series })
                }
              >
                {SERIES_META.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label} ({s.unit})
                  </option>
                ))}
              </select>
            </div>
            <div class={styles.field}>
              <label class={styles.fieldLabel}>Operatore</label>
              <select
                class={`${styles.select} mono`}
                value={trigger.op}
                disabled={disabled}
                onChange={(e) => onChange({ ...trigger, op: (e.target as HTMLSelectElement).value as Op })}
              >
                {OP_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div class={styles.field}>
              <label class={styles.fieldLabel}>Valore scatto</label>
              <input
                type="number"
                step="0.05"
                class={`${styles.input} tnum`}
                value={trigger.value}
                disabled={disabled}
                onInput={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(v)) onChange({ ...trigger, value: v });
                }}
              />
            </div>
          </div>
          <div class={`${styles.row} ${styles.row2}`}>
            <div class={styles.field}>
              <label class={styles.fieldLabel}>Isteresi / rientro (opzionale)</label>
              <input
                type="number"
                step="0.05"
                placeholder="Nessuna isteresi"
                class={`${styles.input} tnum`}
                value={trigger.reset ?? ''}
                disabled={disabled}
                onInput={(e) => {
                  const raw = (e.target as HTMLInputElement).value.trim();
                  if (!raw) {
                    onChange({ ...trigger, reset: null });
                    return;
                  }
                  const v = Number(raw);
                  if (Number.isFinite(v)) onChange({ ...trigger, reset: v });
                }}
              />
            </div>
            <div class={styles.field}>
              <label class={styles.fieldLabel}>Permanenza for_s (secondi)</label>
              <input
                type="number"
                min={0}
                step={10}
                class={`${styles.input} tnum`}
                value={trigger.for_s ?? 0}
                disabled={disabled}
                onInput={(e) => {
                  const v = Math.max(0, Math.round(Number((e.target as HTMLInputElement).value)));
                  if (Number.isFinite(v)) onChange({ ...trigger, for_s: v });
                }}
              />
            </div>
          </div>
        </>
      )}

      {trigger.type === 'bit' && (
        <div class={`${styles.row} ${styles.row2}`}>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Byte B3</label>
            <select
              class={styles.select}
              value={trigger.byte}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...trigger, byte: (e.target as HTMLSelectElement).value as StatusByte })
              }
            >
              {(Object.keys(STATUS_BYTE_BITS) as StatusByte[]).map((b) => (
                <option key={b} value={b}>
                  {STATUS_BYTE_BITS[b].label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Bit</label>
            <select
              class={styles.select}
              value={trigger.bit}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...trigger, bit: Number((e.target as HTMLSelectElement).value) })
              }
            >
              {STATUS_BYTE_BITS[trigger.byte].bits.map((b) => (
                <option key={b.bit} value={b.bit}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Condizione bit</label>
            <select
              class={styles.select}
              value={trigger.set === false ? '0' : '1'}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...trigger, set: (e.target as HTMLSelectElement).value === '1' })
              }
            >
              <option value="1">Bit attivo (1)</option>
              <option value="0">Bit spento (0)</option>
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Permanenza for_s (s)</label>
            <input
              type="number"
              min={0}
              class={`${styles.input} tnum`}
              value={trigger.for_s ?? 0}
              disabled={disabled}
              onInput={(e) => {
                const v = Math.max(0, Math.round(Number((e.target as HTMLInputElement).value)));
                if (Number.isFinite(v)) onChange({ ...trigger, for_s: v });
              }}
            />
          </div>
        </div>
      )}

      {trigger.type === 'phase' && (
        <div class={`${styles.row} ${styles.row2}`}>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Da fase (from)</label>
            <select
              class={styles.select}
              value={trigger.from ?? ''}
              disabled={disabled}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                onChange({ ...trigger, from: v ? (v as Phase) : null });
              }}
            >
              <option value="">Qualsiasi fase</option>
              {PHASE_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Verso fase (to)</label>
            <select
              class={styles.select}
              value={trigger.to ?? ''}
              disabled={disabled}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                onChange({ ...trigger, to: v ? (v as Phase) : null });
              }}
            >
              <option value="">Qualsiasi fase</option>
              {PHASE_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {trigger.type === 'no_data' && (
        <div class={styles.field}>
          <label class={styles.fieldLabel}>Nessun campione ricevuto per (secondi &gt; 0)</label>
          <input
            type="number"
            min={1}
            step={60}
            class={`${styles.input} tnum`}
            value={trigger.for_s}
            disabled={disabled}
            onInput={(e) => {
              const v = Math.max(1, Math.round(Number((e.target as HTMLInputElement).value)));
              if (Number.isFinite(v)) onChange({ type: 'no_data', for_s: v });
            }}
          />
        </div>
      )}

      {trigger.type === 'cron' && (
        <>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Espressione Cron (5 campi: min ora giorno mese g_sett)</label>
            <input
              type="text"
              class={`${styles.input} mono`}
              value={trigger.cron}
              disabled={disabled}
              placeholder="0 * * * *"
              onInput={(e) => onChange({ type: 'cron', cron: (e.target as HTMLInputElement).value })}
            />
          </div>
          {!disabled && (
            <div class={styles.chipGroup}>
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.cron}
                  type="button"
                  class={`${styles.chip} ${trigger.cron === p.cron ? styles.chipActive : ''}`}
                  onClick={() => onChange({ type: 'cron', cron: p.cron })}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {trigger.type === 'event' && (
        <>
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Nome o prefisso evento</label>
            <input
              type="text"
              class={`${styles.input} mono`}
              value={trigger.name}
              disabled={disabled}
              placeholder="link.disconnected"
              onInput={(e) => onChange({ type: 'event', name: (e.target as HTMLInputElement).value })}
            />
          </div>
          {!disabled && (
            <div class={styles.chipGroup}>
              {EVENT_PRESETS.map((ev) => (
                <button
                  key={ev}
                  type="button"
                  class={`${styles.chip} ${trigger.name === ev ? styles.chipActive : ''}`}
                  onClick={() => onChange({ type: 'event', name: ev })}
                >
                  {ev}
                </button>
              ))}
            </div>
          )}
          <p class={styles.hint}>Prefissi ammessi: link.*, settings.external, action.*</p>
        </>
      )}
    </div>
  );
}
