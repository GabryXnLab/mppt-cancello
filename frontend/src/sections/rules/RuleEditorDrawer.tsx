import { useEffect, useState } from 'preact/hooks';
import { ApiError, createRule, updateRule } from '@/core/api/client';
import type { DeviceSchemaResponse, Schemas } from '@/core/api/types';
import { isAdmin, isOperator } from '@/core/auth/store';
import { phaseLabel } from '@/core/format';
import {
  BIT_DESCRIPTIONS,
  CRON_PRESETS,
  detectPermissionMismatches,
  EVENT_PRESETS,
  FALLBACK_COMMANDS,
  FALLBACK_PARAMS,
  formatWriteValue,
  getCommandLabel,
  getParamMeta,
  OPS_META,
  PHASES_LIST,
  PRIORITY_META,
  SERIES_LIST,
  SERIES_META,
  slugifyRuleId,
  STATUS_BYTE_META,
  TRIGGER_TYPES,
  validateRuleDraft,
  type Condition,
  type Op,
  type Phase,
  type Priority,
  type Rule,
  type RuleAction,
  type RuleItem,
  type Series,
  type StatusByte,
  type Trigger,
} from './ruleMeta';
import styles from './RuleEditorDrawer.module.css';

interface RuleEditorDrawerProps {
  mode: 'create' | 'edit';
  initialRule: Rule;
  initialEnabled: boolean;
  schema: DeviceSchemaResponse | null;
  macroIds: string[];
  onClose: () => void;
  onSaved: (saved: RuleItem) => void;
}

function defaultTriggerOfType(type: Trigger['type']): Trigger {
  switch (type) {
    case 'threshold':
      return { type: 'threshold', series: 'batt_v', op: '<', value: 12.1, reset: 12.5, for_s: 300 };
    case 'bit':
      return { type: 'bit', byte: 'alarms', bit: 1, set: true, for_s: 60 };
    case 'phase':
      return { type: 'phase', from: null, to: 'float' };
    case 'no_data':
      return { type: 'no_data', for_s: 600 };
    case 'cron':
      return { type: 'cron', cron: '0 8 * * *' };
    case 'event':
      return { type: 'event', name: 'link.disconnected' };
  }
}

function defaultConditionOfType(type: Condition['type']): Condition {
  switch (type) {
    case 'series':
      return { type: 'series', series: 'pv_v', op: '>', value: 10.0 };
    case 'phase':
      return { type: 'phase', phases: ['bulk', 'absorb'] };
    case 'bit':
      return { type: 'bit', byte: 'outputs', bit: 1, set: true };
    case 'hours':
      return { type: 'hours', from: 8, to: 18 };
  }
}

function defaultActionOfType(type: RuleAction['type']): RuleAction {
  switch (type) {
    case 'notify':
      return { type: 'notify', priority: 'default', title: '', body: '' };
    case 'command':
      return { type: 'command', key: 'silence_buzzer', duration_s: null };
    case 'write':
      return { type: 'write', key: 'float_voltage', value: 1380 };
    case 'macro':
      return { type: 'macro', name: '' };
    case 'pause':
      return { type: 'pause', duration_s: 3600 };
  }
}

function cloneRule(rule: Rule): Rule {
  return JSON.parse(JSON.stringify(rule)) as Rule;
}

export function RuleEditorDrawer({
  mode,
  initialRule,
  initialEnabled,
  schema,
  macroIds,
  onClose,
  onSaved,
}: RuleEditorDrawerProps) {
  const admin = isAdmin.value;
  const operator = isOperator.value;

  const [draft, setDraft] = useState<Rule>(() => cloneRule(initialRule));
  const [enabled, setEnabled] = useState<boolean>(() => (admin ? initialEnabled : false));
  const [idTouched, setIdTouched] = useState<boolean>(mode === 'edit' || Boolean(initialRule.id));
  const [busy, setBusy] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const commandOptions =
    schema?.commands?.map((c) => ({
      key: c.key,
      label: `${c.label.it} (${c.key})`,
      timedOnly: c.timed_only,
    })) ??
    FALLBACK_COMMANDS.map((c) => ({
      key: c.key,
      label: `${c.label} (${c.key})`,
      timedOnly: c.timedOnly,
    }));

  const paramOptions =
    schema?.params?.map((p) => ({
      key: p.key,
      label: `${p.label.it} (${p.key})`,
    })) ??
    FALLBACK_PARAMS.map((p) => ({
      key: p.key,
      label: `${p.label} (${p.key})`,
    }));

  const handleNameChange = (value: string) => {
    setDraft((prev) => {
      const next: Rule = { ...prev, name: value };
      if (mode === 'create' && !idTouched) {
        next.id = slugifyRuleId(value);
      }
      return next;
    });
  };

  const setTrigger = (nextTrigger: Trigger) => {
    setDraft((prev) => ({ ...prev, trigger: nextTrigger }));
  };

  const updateCondition = (index: number, next: Condition) => {
    setDraft((prev) => {
      const list = [...(prev.conditions ?? [])];
      list[index] = next;
      return { ...prev, conditions: list };
    });
  };

  const removeCondition = (index: number) => {
    setDraft((prev) => {
      const list = [...(prev.conditions ?? [])];
      list.splice(index, 1);
      return { ...prev, conditions: list };
    });
  };

  const updateAction = (index: number, next: RuleAction) => {
    setDraft((prev) => {
      const list = [...prev.actions];
      list[index] = next;
      return { ...prev, actions: list };
    });
  };

  const removeAction = (index: number) => {
    setDraft((prev) => {
      const list = [...prev.actions];
      list.splice(index, 1);
      return { ...prev, actions: list };
    });
  };

  const handleSubmit = async (ev: Event) => {
    ev.preventDefault();
    if (!operator || busy) return;

    // Normalizza payload per matchare Rule + EnabledFlag
    const cleanRule: Rule = {
      id: draft.id.trim(),
      name: (draft.name ?? '').trim(),
      trigger:
        draft.trigger.type === 'event'
          ? { type: 'event', name: draft.trigger.name.trim() }
          : draft.trigger.type === 'cron'
            ? { type: 'cron', cron: draft.trigger.cron.trim() }
            : draft.trigger,
      conditions: draft.conditions ?? [],
      actions: draft.actions.map((a) =>
        a.type === 'notify'
          ? {
              type: 'notify',
              priority: a.priority ?? 'default',
              title: a.title.trim(),
              body: (a.body ?? '').trim(),
            }
          : a.type === 'macro'
            ? { type: 'macro', name: a.name.trim() }
            : a,
      ),
      cooldown_s: Math.max(0, Math.round(draft.cooldown_s ?? 0)),
      permissions: admin
        ? {
            may_command: Boolean(draft.permissions?.may_command),
            may_write: Boolean(draft.permissions?.may_write),
            may_touch_load: Boolean(draft.permissions?.may_touch_load),
          }
        : { may_command: false, may_write: false, may_touch_load: false },
    };

    const errs = validateRuleDraft(cleanRule);
    if (!admin) {
      if (cleanRule.actions.some((a) => a.type !== 'notify')) {
        errs.push('Ruolo Operatore: puoi salvare solo azioni di tipo Notifica.');
      }
    }
    if (errs.length > 0) {
      setValidationErrors(errs);
      return;
    }

    setValidationErrors([]);
    setApiError(null);
    setBusy(true);

    try {
      const payload: Rule & Schemas['EnabledFlag'] = {
        ...cleanRule,
        enabled: admin ? enabled : false,
      };
      const saved =
        mode === 'create'
          ? await createRule(payload)
          : await updateRule(cleanRule.id, payload);
      onSaved(saved);
    } catch (err) {
      setApiError(err instanceof ApiError ? err.detail : 'Salvataggio regola non riuscito.');
    } finally {
      setBusy(false);
    }
  };

  const perms = draft.permissions ?? {};
  const permWarnings = admin ? detectPermissionMismatches(draft) : [];
  const trg = draft.trigger;

  return (
    <div
      class={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'create' ? 'Nuova regola automatica' : `Modifica regola ${draft.id}`}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !busy) onClose();
      }}
    >
      <form class={styles.drawer} onSubmit={(ev) => void handleSubmit(ev)}>
        <div class={styles.header}>
          <div class={styles.headerTitles}>
            <span class="label-tech">
              {mode === 'create' ? 'NUOVA REGOLA AUTOMATICA' : `MODIFICA REGOLA · ${draft.id}`}
            </span>
            <h2 class={styles.title}>{(draft.name ?? '').trim() || draft.id || 'Regola senza nome'}</h2>
          </div>
          <button
            type="button"
            class={styles.closeBtn}
            disabled={busy}
            onClick={onClose}
            aria-label="Chiudi editor"
          >
            ✕
          </button>
        </div>

        <div class={styles.scrollBody}>
          <div class={styles.roleBanner}>
            {admin ? (
              <>
                <strong>Accesso Admin completo:</strong> puoi abilitare subito la regola, assegnare permessi{' '}
                <code class="mono">may_command</code> / <code class="mono">may_write</code> /{' '}
                <code class="mono">may_touch_load</code> ed eseguire comandi, scritture, macro o pause.
              </>
            ) : operator ? (
              <>
                <strong>Modalità Operatore:</strong> puoi creare o modificare solo regole <strong>spente</strong> di{' '}
                <strong>sola notifica</strong>. L’attivazione e i permessi di comando/scrittura spettano all’admin.
              </>
            ) : (
              <>
                <strong>Sola lettura (Viewer):</strong> non hai i permessi per salvare modifiche alle regole.
              </>
            )}
          </div>

          {/* IDENTITÀ */}
          <div class={styles.block}>
            <div class={styles.blockHead}>
              <span class={styles.blockTitle}>Identità e stato</span>
            </div>

            <div class={styles.grid2}>
              <label class={styles.field}>
                <span class={styles.fieldLabel}>Nome leggibile</span>
                <input
                  type="text"
                  class={styles.input}
                  value={draft.name ?? ''}
                  placeholder="Es. Batteria bassa invernale"
                  onInput={(ev) => handleNameChange((ev.target as HTMLInputElement).value)}
                />
              </label>

              <label class={styles.field}>
                <span class={styles.fieldLabel}>ID univoco (slug)</span>
                <input
                  type="text"
                  class={`${styles.input} mono`}
                  value={draft.id}
                  disabled={mode === 'edit'}
                  placeholder="es. batteria-bassa-inverno"
                  onInput={(ev) => {
                    setIdTouched(true);
                    setDraft((p) => ({ ...p, id: (ev.target as HTMLInputElement).value }));
                  }}
                />
                <span class={styles.fieldHint}>
                  {mode === 'edit' ? 'ID immutabile in modifica.' : 'Solo a-z, 0-9, `_`, `-` (max 64).'}
                </span>
              </label>
            </div>

            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={enabled}
                disabled={!admin}
                onChange={(ev) => setEnabled((ev.target as HTMLInputElement).checked)}
              />
              <span class={styles.checkText}>
                <strong>Regola abilitata</strong>
                <span class={styles.checkHint}>
                  {admin
                    ? 'Il motore la valuta al più entro un minuto dal salvataggio.'
                    : 'Bloccato: come Operatore le nuove regole nascono spente (abilitazione solo Admin).'}
                </span>
              </span>
            </label>
          </div>

          {/* 01 · TRIGGER */}
          <div class={styles.block}>
            <div class={styles.blockHead}>
              <span class={styles.blockTitle}>01 · Trigger (innesco)</span>
            </div>

            <div class={styles.typeGrid}>
              {TRIGGER_TYPES.map((t) => {
                const active = trg.type === t.type;
                return (
                  <button
                    key={t.type}
                    type="button"
                    class={`${styles.typeBtn} ${active ? styles.typeBtnActive : ''}`}
                    onClick={() => {
                      if (trg.type !== t.type) setTrigger(defaultTriggerOfType(t.type));
                    }}
                  >
                    <span class={styles.typeBtnTitle}>{t.label}</span>
                    <span class={styles.typeBtnSub}>{t.mode}</span>
                  </button>
                );
              })}
            </div>

            {trg.type === 'threshold' && (() => {
              const sMeta = SERIES_META[trg.series];
              return (
                <>
                  <div class={styles.grid3}>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Serie ({sMeta.unit})</span>
                      <select
                        class={styles.select}
                        value={trg.series}
                        onChange={(ev) =>
                          setTrigger({
                            ...trg,
                            series: (ev.target as HTMLSelectElement).value as Series,
                          })
                        }
                      >
                        {SERIES_LIST.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label} ({s.unit})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Operatore</span>
                      <select
                        class={styles.select}
                        value={trg.op}
                        onChange={(ev) =>
                          setTrigger({
                            ...trg,
                            op: (ev.target as HTMLSelectElement).value as Op,
                          })
                        }
                      >
                        {OPS_META.map((o) => (
                          <option key={o.op} value={o.op}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Valore soglia ({sMeta.unit})</span>
                      <input
                        type="number"
                        step="any"
                        class={`${styles.input} tnum`}
                        value={Number.isFinite(trg.value) ? String(trg.value) : ''}
                        onInput={(ev) => {
                          const v = Number((ev.target as HTMLInputElement).value);
                          setTrigger({ ...trg, value: Number.isNaN(v) ? 0 : v });
                        }}
                      />
                    </label>
                  </div>

                  <div class={styles.grid2}>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Rientro / Isteresi ({sMeta.unit}, opzionale)</span>
                      <input
                        type="number"
                        step="any"
                        class={`${styles.input} tnum`}
                        value={trg.reset != null ? String(trg.reset) : ''}
                        placeholder="Vuoto = rientro diretto alla soglia"
                        onInput={(ev) => {
                          const raw = (ev.target as HTMLInputElement).value.trim();
                          setTrigger({
                            ...trg,
                            reset: raw === '' ? null : Number(raw),
                          });
                        }}
                      />
                      <span class={styles.fieldHint}>
                        Deve stare dalla parte opposta della soglia (es. soglia &lt; 12,0 V → rientro ≥ 12,4 V).
                      </span>
                    </label>

                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Permanenza for_s (secondi)</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        class={`${styles.input} tnum`}
                        value={String(trg.for_s ?? 0)}
                        onInput={(ev) => {
                          const v = Math.max(0, Math.round(Number((ev.target as HTMLInputElement).value) || 0));
                          setTrigger({ ...trg, for_s: v });
                        }}
                      />
                      <div class={styles.presetRow}>
                        {[0, 60, 120, 300, 600].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            class={`${styles.chipBtn} tnum ${(trg.for_s ?? 0) === sec ? styles.chipBtnActive : ''}`}
                            onClick={() => setTrigger({ ...trg, for_s: sec })}
                          >
                            {sec === 0 ? '0 s' : sec < 60 ? `${sec} s` : `${sec / 60} m`}
                          </button>
                        ))}
                      </div>
                    </label>
                  </div>
                </>
              );
            })()}

            {trg.type === 'bit' && (
              <>
                <div class={styles.grid2}>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>Byte di stato B3</span>
                    <select
                      class={styles.select}
                      value={trg.byte}
                      onChange={(ev) =>
                        setTrigger({
                          ...trg,
                          byte: (ev.target as HTMLSelectElement).value as StatusByte,
                        })
                      }
                    >
                      {(['alarms', 'charge', 'outputs'] as StatusByte[]).map((b) => (
                        <option key={b} value={b}>
                          {STATUS_BYTE_META[b].label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>Bit (0–7)</span>
                    <select
                      class={styles.select}
                      value={String(trg.bit)}
                      onChange={(ev) =>
                        setTrigger({
                          ...trg,
                          bit: Number((ev.target as HTMLSelectElement).value),
                        })
                      }
                    >
                      {BIT_DESCRIPTIONS[trg.byte].map((b) => (
                        <option key={b.bit} value={String(b.bit)}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div class={styles.grid2}>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>Stato atteso</span>
                    <select
                      class={styles.select}
                      value={trg.set === false ? '0' : '1'}
                      onChange={(ev) =>
                        setTrigger({
                          ...trg,
                          set: (ev.target as HTMLSelectElement).value === '1',
                        })
                      }
                    >
                      <option value="1">1 — Bit attivo / acceso</option>
                      <option value="0">0 — Bit spento / assente</option>
                    </select>
                  </label>

                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>Permanenza for_s (secondi)</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      class={`${styles.input} tnum`}
                      value={String(trg.for_s ?? 0)}
                      onInput={(ev) =>
                        setTrigger({
                          ...trg,
                          for_s: Math.max(0, Math.round(Number((ev.target as HTMLInputElement).value) || 0)),
                        })
                      }
                    />
                  </label>
                </div>
              </>
            )}

            {trg.type === 'phase' && (
              <div class={styles.grid2}>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>Da fase (from)</span>
                  <select
                    class={styles.select}
                    value={trg.from ?? ''}
                    onChange={(ev) => {
                      const val = (ev.target as HTMLSelectElement).value;
                      setTrigger({ ...trg, from: val ? (val as Phase) : null });
                    }}
                  >
                    <option value="">Qualsiasi fase precedente</option>
                    {PHASES_LIST.map((p) => (
                      <option key={p} value={p}>
                        {phaseLabel(p)} ({p})
                      </option>
                    ))}
                  </select>
                </label>

                <label class={styles.field}>
                  <span class={styles.fieldLabel}>A fase (to)</span>
                  <select
                    class={styles.select}
                    value={trg.to ?? ''}
                    onChange={(ev) => {
                      const val = (ev.target as HTMLSelectElement).value;
                      setTrigger({ ...trg, to: val ? (val as Phase) : null });
                    }}
                  >
                    <option value="">Qualsiasi nuova fase</option>
                    {PHASES_LIST.map((p) => (
                      <option key={p} value={p}>
                        {phaseLabel(p)} ({p})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {trg.type === 'no_data' && (
              <label class={styles.field}>
                <span class={styles.fieldLabel}>Silenzio dati for_s (secondi &gt; 0)</span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  class={`${styles.input} tnum`}
                  value={String(trg.for_s)}
                  onInput={(ev) =>
                    setTrigger({
                      type: 'no_data',
                      for_s: Math.max(1, Math.round(Number((ev.target as HTMLInputElement).value) || 60)),
                    })
                  }
                />
                <div class={styles.presetRow}>
                  {[300, 600, 1800, 3600].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      class={`${styles.chipBtn} tnum ${trg.for_s === sec ? styles.chipBtnActive : ''}`}
                      onClick={() => setTrigger({ type: 'no_data', for_s: sec })}
                    >
                      {sec / 60} min
                    </button>
                  ))}
                </div>
              </label>
            )}

            {trg.type === 'cron' && (
              <div class={styles.field}>
                <span class={styles.fieldLabel}>Espressione Cron (5 campi nel fuso del server)</span>
                <input
                  type="text"
                  class={`${styles.input} mono`}
                  value={trg.cron}
                  placeholder="0 8 * * *"
                  onInput={(ev) =>
                    setTrigger({ type: 'cron', cron: (ev.target as HTMLInputElement).value })
                  }
                />
                <div class={styles.presetRow}>
                  {CRON_PRESETS.map((p) => (
                    <button
                      key={p.cron}
                      type="button"
                      class={`${styles.chipBtn} ${trg.cron === p.cron ? styles.chipBtnActive : ''}`}
                      onClick={() => setTrigger({ type: 'cron', cron: p.cron })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <span class={styles.fieldHint}>
                  Campi: minuto (0–59) · ora (0–23) · giorno mese (1–31) · mese (1–12) · giorno sett. (0–6, 0=dom).
                </span>
              </div>
            )}

            {trg.type === 'event' && (
              <div class={styles.field}>
                <span class={styles.fieldLabel}>Nome o prefisso evento</span>
                <input
                  type="text"
                  class={`${styles.input} mono`}
                  value={trg.name}
                  placeholder="link.disconnected"
                  onInput={(ev) =>
                    setTrigger({ type: 'event', name: (ev.target as HTMLInputElement).value })
                  }
                />
                <div class={styles.presetRow}>
                  {EVENT_PRESETS.map((e) => (
                    <button
                      key={e.name}
                      type="button"
                      class={`${styles.chipBtn} ${trg.name === e.name ? styles.chipBtnActive : ''}`}
                      onClick={() => setTrigger({ type: 'event', name: e.name })}
                      title={e.label}
                    >
                      {e.name}
                    </button>
                  ))}
                </div>
                <span class={styles.fieldHint}>
                  Prefissi ammessi: <code class="mono">link.*</code>,{' '}
                  <code class="mono">settings.external</code>, <code class="mono">action.*</code>.
                </span>
              </div>
            )}
          </div>

          {/* 02 · CONDIZIONI */}
          <div class={styles.block}>
            <div class={styles.blockHead}>
              <span class={styles.blockTitle}>02 · Condizioni (AND logico, opzionali)</span>
              <button
                type="button"
                class={styles.addBtn}
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    conditions: [...(p.conditions ?? []), defaultConditionOfType('series')],
                  }))
                }
              >
                + Aggiungi condizione
              </button>
            </div>

            {(!draft.conditions || draft.conditions.length === 0) && (
              <span class={styles.fieldHint}>
                Nessuna condizione aggiunta: la regola scatta appena il trigger è soddisfatto.
              </span>
            )}

            {(draft.conditions ?? []).map((cond, idx) => (
              <div key={idx} class={styles.subCard}>
                <div class={styles.subCardHead}>
                  <span class="label-tech">CONDIZIONE #{idx + 1}</span>
                  <div class={styles.presetRow}>
                    <select
                      class={styles.select}
                      style={{ minHeight: '34px', width: 'auto' }}
                      value={cond.type}
                      onChange={(ev) =>
                        updateCondition(
                          idx,
                          defaultConditionOfType((ev.target as HTMLSelectElement).value as Condition['type']),
                        )
                      }
                    >
                      <option value="series">Serie vs valore</option>
                      <option value="phase">Fase di carica</option>
                      <option value="bit">Bit B3</option>
                      <option value="hours">Fascia oraria locale</option>
                    </select>
                    <button
                      type="button"
                      class={styles.removeBtn}
                      onClick={() => removeCondition(idx)}
                    >
                      Rimuovi
                    </button>
                  </div>
                </div>

                {cond.type === 'series' && (
                  <div class={styles.grid3}>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Serie</span>
                      <select
                        class={styles.select}
                        value={cond.series}
                        onChange={(ev) =>
                          updateCondition(idx, {
                            ...cond,
                            series: (ev.target as HTMLSelectElement).value as Series,
                          })
                        }
                      >
                        {SERIES_LIST.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label} ({s.unit})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Operatore</span>
                      <select
                        class={styles.select}
                        value={cond.op}
                        onChange={(ev) =>
                          updateCondition(idx, {
                            ...cond,
                            op: (ev.target as HTMLSelectElement).value as Op,
                          })
                        }
                      >
                        {OPS_META.map((o) => (
                          <option key={o.op} value={o.op}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Valore</span>
                      <input
                        type="number"
                        step="any"
                        class={`${styles.input} tnum`}
                        value={String(cond.value)}
                        onInput={(ev) => {
                          const v = Number((ev.target as HTMLInputElement).value);
                          updateCondition(idx, { ...cond, value: Number.isNaN(v) ? 0 : v });
                        }}
                      />
                    </label>
                  </div>
                )}

                {cond.type === 'phase' && (
                  <div class={styles.field}>
                    <span class={styles.fieldLabel}>Fasi ammesse</span>
                    <div class={styles.presetRow}>
                      {PHASES_LIST.map((p) => {
                        const selected = cond.phases.includes(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            class={`${styles.chipBtn} ${selected ? styles.chipBtnActive : ''}`}
                            onClick={() => {
                              const next = selected
                                ? cond.phases.filter((x) => x !== p)
                                : [...cond.phases, p];
                              updateCondition(idx, { ...cond, phases: next });
                            }}
                          >
                            {phaseLabel(p)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {cond.type === 'bit' && (
                  <div class={styles.grid3}>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Byte</span>
                      <select
                        class={styles.select}
                        value={cond.byte}
                        onChange={(ev) =>
                          updateCondition(idx, {
                            ...cond,
                            byte: (ev.target as HTMLSelectElement).value as StatusByte,
                          })
                        }
                      >
                        {(['alarms', 'charge', 'outputs'] as StatusByte[]).map((b) => (
                          <option key={b} value={b}>
                            {STATUS_BYTE_META[b].shortLabel}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Bit</span>
                      <select
                        class={styles.select}
                        value={String(cond.bit)}
                        onChange={(ev) =>
                          updateCondition(idx, {
                            ...cond,
                            bit: Number((ev.target as HTMLSelectElement).value),
                          })
                        }
                      >
                        {BIT_DESCRIPTIONS[cond.byte].map((b) => (
                          <option key={b.bit} value={String(b.bit)}>
                            {b.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Stato</span>
                      <select
                        class={styles.select}
                        value={cond.set === false ? '0' : '1'}
                        onChange={(ev) =>
                          updateCondition(idx, {
                            ...cond,
                            set: (ev.target as HTMLSelectElement).value === '1',
                          })
                        }
                      >
                        <option value="1">1 (Attivo)</option>
                        <option value="0">0 (Spento)</option>
                      </select>
                    </label>
                  </div>
                )}

                {cond.type === 'hours' && (
                  <>
                    <div class={styles.grid2}>
                      <label class={styles.field}>
                        <span class={styles.fieldLabel}>Dalle ore (0–23)</span>
                        <input
                          type="number"
                          min="0"
                          max="23"
                          step="1"
                          class={`${styles.input} tnum`}
                          value={String(cond.from)}
                          onInput={(ev) =>
                            updateCondition(idx, {
                              ...cond,
                              from: Math.max(0, Math.min(23, Math.round(Number((ev.target as HTMLInputElement).value) || 0))),
                            })
                          }
                        />
                      </label>
                      <label class={styles.field}>
                        <span class={styles.fieldLabel}>Alle ore escluse (0–24)</span>
                        <input
                          type="number"
                          min="0"
                          max="24"
                          step="1"
                          class={`${styles.input} tnum`}
                          value={String(cond.to)}
                          onInput={(ev) =>
                            updateCondition(idx, {
                              ...cond,
                              to: Math.max(0, Math.min(24, Math.round(Number((ev.target as HTMLInputElement).value) || 0))),
                            })
                          }
                        />
                      </label>
                    </div>
                    {cond.from > cond.to && (
                      <span class={styles.fieldHint}>
                        Intervallo notturno che attraversa la mezzanotte: attivo dalle {String(cond.from).padStart(2, '0')}:00 alle {String(cond.to).padStart(2, '0')}:00.
                      </span>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>

          {/* 03 · AZIONI */}
          <div class={styles.block}>
            <div class={styles.blockHead}>
              <span class={styles.blockTitle}>03 · Azioni allo scatto (minimo 1)</span>
              <button
                type="button"
                class={styles.addBtn}
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    actions: [...p.actions, defaultActionOfType('notify')],
                  }))
                }
              >
                + Aggiungi azione
              </button>
            </div>

            {draft.actions.map((act, idx) => (
              <div key={idx} class={styles.subCard}>
                <div class={styles.subCardHead}>
                  <span class="label-tech">AZIONE #{idx + 1}</span>
                  <div class={styles.presetRow}>
                    <select
                      class={styles.select}
                      style={{ minHeight: '34px', width: 'auto' }}
                      value={act.type}
                      onChange={(ev) => {
                        const nextType = (ev.target as HTMLSelectElement).value as RuleAction['type'];
                        if (!admin && nextType !== 'notify') return;
                        updateAction(idx, defaultActionOfType(nextType));
                      }}
                    >
                      <option value="notify">Notifica (ntfy / Telegram)</option>
                      <option value="command" disabled={!admin}>
                        Comando regolatore {!admin ? '(Solo Admin)' : ''}
                      </option>
                      <option value="write" disabled={!admin}>
                        Scrittura parametro B2 {!admin ? '(Solo Admin)' : ''}
                      </option>
                      <option value="macro" disabled={!admin}>
                        Avvia macro {!admin ? '(Solo Admin)' : ''}
                      </option>
                      <option value="pause" disabled={!admin}>
                        Pausa automazioni {!admin ? '(Solo Admin)' : ''}
                      </option>
                    </select>
                    {draft.actions.length > 1 && (
                      <button
                        type="button"
                        class={styles.removeBtn}
                        onClick={() => removeAction(idx)}
                      >
                        Rimuovi
                      </button>
                    )}
                  </div>
                </div>

                {act.type === 'notify' && (
                  <>
                    <div class={styles.grid2}>
                      <label class={styles.field}>
                        <span class={styles.fieldLabel}>Priorità</span>
                        <select
                          class={styles.select}
                          value={act.priority ?? 'default'}
                          onChange={(ev) =>
                            updateAction(idx, {
                              ...act,
                              priority: (ev.target as HTMLSelectElement).value as Priority,
                            })
                          }
                        >
                          {(['low', 'default', 'high', 'urgent'] as Priority[]).map((p) => (
                            <option key={p} value={p}>
                              {PRIORITY_META[p].label} ({p})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label class={styles.field}>
                        <span class={styles.fieldLabel}>Titolo notifica</span>
                        <input
                          type="text"
                          class={styles.input}
                          value={act.title}
                          placeholder="Es. Batteria bassa"
                          onInput={(ev) =>
                            updateAction(idx, {
                              ...act,
                              title: (ev.target as HTMLInputElement).value,
                            })
                          }
                        />
                      </label>
                    </div>

                    <label class={styles.field}>
                      <span class={styles.fieldLabel}>Messaggio (opzionale)</span>
                      <textarea
                        class={styles.textarea}
                        value={act.body ?? ''}
                        placeholder="Dettaglio inviato nei canali notifiche…"
                        onInput={(ev) =>
                          updateAction(idx, {
                            ...act,
                            body: (ev.target as HTMLTextAreaElement).value,
                          })
                        }
                      />
                    </label>
                  </>
                )}

                {act.type === 'command' && (() => {
                  const cmdMeta = getCommandLabel(act.key, schema);
                  const needsDur = cmdMeta.timedOnly || act.key === 'block_charge' || act.key === 'load_off';
                  return (
                    <>
                      <div class={styles.grid2}>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>Comando</span>
                          <select
                            class={styles.select}
                            value={act.key}
                            onChange={(ev) => {
                              const k = (ev.target as HTMLSelectElement).value;
                              const info = getCommandLabel(k, schema);
                              updateAction(idx, {
                                type: 'command',
                                key: k,
                                duration_s: info.timedOnly ? (act.duration_s || 1800) : null,
                              });
                            }}
                          >
                            {commandOptions.map((c) => (
                              <option key={c.key} value={c.key}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>
                            Durata a tempo (s){needsDur ? ' · obbligatoria' : ' · opzionale'}
                          </span>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            class={`${styles.input} tnum`}
                            value={act.duration_s != null ? String(act.duration_s) : ''}
                            placeholder={needsDur ? 'Es. 1800' : 'Istantaneo'}
                            onInput={(ev) => {
                              const raw = (ev.target as HTMLInputElement).value.trim();
                              updateAction(idx, {
                                ...act,
                                duration_s: raw === '' ? null : Math.max(1, Math.round(Number(raw) || 0)),
                              });
                            }}
                          />
                        </label>
                      </div>
                      {(act.key === 'load_off' || act.key === 'load_on') && (
                        <div class={styles.warnBox}>
                          Nota sito: con <code class="mono">link_power=load</code>, l’interblocco rifiuta lo spegnimento dell’uscita DC (spegnerebbe Elfin e router 4G).
                        </div>
                      )}
                    </>
                  );
                })()}

                {act.type === 'write' && (() => {
                  const pMeta = getParamMeta(act.key, schema);
                  return (
                    <>
                      <div class={styles.grid2}>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>Parametro B2</span>
                          <select
                            class={styles.select}
                            value={act.key}
                            onChange={(ev) =>
                              updateAction(idx, {
                                ...act,
                                key: (ev.target as HTMLSelectElement).value,
                              })
                            }
                          >
                            {paramOptions.map((p) => (
                              <option key={p.key} value={p.key}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>Valore intero di registro (raw)</span>
                          <input
                            type="number"
                            step="1"
                            class={`${styles.input} tnum`}
                            value={String(act.value)}
                            onInput={(ev) => {
                              const v = Math.round(Number((ev.target as HTMLInputElement).value) || 0);
                              updateAction(idx, { ...act, value: v });
                            }}
                          />
                          <span class={styles.fieldHint}>
                            Anteprima: <strong class="tnum">{formatWriteValue(act.key, act.value, schema)}</strong>
                            {pMeta.param
                              ? ` · limiti effettivi ${pMeta.param.effective_min}..${pMeta.param.effective_max}`
                              : ' · (es. 1380 = 13,80 V)'}
                          </span>
                        </label>
                      </div>
                    </>
                  );
                })()}

                {act.type === 'macro' && (
                  <div class={styles.field}>
                    <span class={styles.fieldLabel}>ID Macro da avviare</span>
                    {macroIds.length > 0 && (
                      <div class={styles.presetRow}>
                        {macroIds.map((m) => (
                          <button
                            key={m}
                            type="button"
                            class={`${styles.chipBtn} ${act.name === m ? styles.chipBtnActive : ''}`}
                            onClick={() => updateAction(idx, { type: 'macro', name: m })}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                    <input
                      type="text"
                      class={`${styles.input} mono`}
                      value={act.name}
                      placeholder="es. ricarica-emergenza"
                      onInput={(ev) =>
                        updateAction(idx, {
                          type: 'macro',
                          name: (ev.target as HTMLInputElement).value,
                        })
                      }
                    />
                  </div>
                )}

                {act.type === 'pause' && (
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>Durata pausa automazioni (secondi &gt; 0)</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      class={`${styles.input} tnum`}
                      value={String(act.duration_s)}
                      onInput={(ev) =>
                        updateAction(idx, {
                          type: 'pause',
                          duration_s: Math.max(1, Math.round(Number((ev.target as HTMLInputElement).value) || 60)),
                        })
                      }
                    />
                    <div class={styles.presetRow}>
                      {[900, 3600, 21600].map((s) => (
                        <button
                          key={s}
                          type="button"
                          class={`${styles.chipBtn} tnum ${act.duration_s === s ? styles.chipBtnActive : ''}`}
                          onClick={() => updateAction(idx, { type: 'pause', duration_s: s })}
                        >
                          {s === 900 ? '15 min' : s === 3600 ? '1 ora' : '6 ore'}
                        </button>
                      ))}
                    </div>
                  </label>
                )}
              </div>
            ))}
          </div>

          {/* 04 · COOLDOWN & PERMESSI */}
          <div class={styles.block}>
            <div class={styles.blockHead}>
              <span class={styles.blockTitle}>04 · Cooldown & Permessi</span>
            </div>

            <label class={styles.field}>
              <span class={styles.fieldLabel}>Cooldown fra due scatti (secondi)</span>
              <input
                type="number"
                min="0"
                step="1"
                class={`${styles.input} tnum`}
                value={String(draft.cooldown_s ?? 0)}
                onInput={(ev) =>
                  setDraft((p) => ({
                    ...p,
                    cooldown_s: Math.max(0, Math.round(Number((ev.target as HTMLInputElement).value) || 0)),
                  }))
                }
              />
              <div class={styles.presetRow}>
                {[0, 300, 900, 1800, 3600].map((s) => (
                  <button
                    key={s}
                    type="button"
                    class={`${styles.chipBtn} tnum ${(draft.cooldown_s ?? 0) === s ? styles.chipBtnActive : ''}`}
                    onClick={() => setDraft((p) => ({ ...p, cooldown_s: s }))}
                  >
                    {s === 0 ? '0 s' : s < 3600 ? `${s / 60} min` : '1 ora'}
                  </button>
                ))}
              </div>
            </label>

            <div class={styles.field}>
              <span class={styles.fieldLabel}>Permessi espliciti (solo Admin)</span>

              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={Boolean(perms.may_command)}
                  disabled={!admin}
                  onChange={(ev) =>
                    setDraft((p) => ({
                      ...p,
                      permissions: { ...p.permissions, may_command: (ev.target as HTMLInputElement).checked },
                    }))
                  }
                />
                <span class={styles.checkText}>
                  <strong class="mono">may_command</strong>
                  <span class={styles.checkHint}>Consente alla regola di inviare comandi `C0` al regolatore.</span>
                </span>
              </label>

              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={Boolean(perms.may_write)}
                  disabled={!admin}
                  onChange={(ev) =>
                    setDraft((p) => ({
                      ...p,
                      permissions: { ...p.permissions, may_write: (ev.target as HTMLInputElement).checked },
                    }))
                  }
                />
                <span class={styles.checkText}>
                  <strong class="mono">may_write</strong>
                  <span class={styles.checkHint}>Consente alla regola di scrivere parametri `D0` sul regolatore.</span>
                </span>
              </label>

              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={Boolean(perms.may_touch_load)}
                  disabled={!admin}
                  onChange={(ev) =>
                    setDraft((p) => ({
                      ...p,
                      permissions: { ...p.permissions, may_touch_load: (ev.target as HTMLInputElement).checked },
                    }))
                  }
                />
                <span class={styles.checkText}>
                  <strong class="mono">may_touch_load</strong>
                  <span class={styles.checkHint}>
                    Autorizza interventi su uscita LOAD / stacco (comunque soggetti all’interblocco <code class="mono">link_power=load</code>).
                  </span>
                </span>
              </label>
            </div>

            {permWarnings.length > 0 && (
              <div class={styles.warnBox}>
                {permWarnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}
          </div>

          {validationErrors.length > 0 && (
            <div class={styles.errorBox} role="alert">
              <strong>Controlla i campi prima di salvare:</strong>
              {validationErrors.map((e, i) => (
                <span key={i}>• {e}</span>
              ))}
            </div>
          )}

          {apiError && (
            <div class={styles.errorBox} role="alert">
              <strong>Risposta server:</strong> {apiError}
            </div>
          )}
        </div>

        <div class={styles.footer}>
          <div class={styles.footerBtns}>
            <button type="button" class={styles.cancelBtn} disabled={busy} onClick={onClose}>
              Annulla
            </button>
            <button type="submit" class={styles.saveBtn} disabled={!operator || busy}>
              {busy
                ? 'Salvataggio…'
                : mode === 'create'
                  ? admin
                    ? 'Crea regola'
                    : 'Crea regola (spenta)'
                  : 'Salva modifiche'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
