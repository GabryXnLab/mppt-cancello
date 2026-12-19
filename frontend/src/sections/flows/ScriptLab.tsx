import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ApiError,
  checkScript,
  createScript,
  deleteScript,
  disableScript,
  dryRunScript,
  enableScript,
  getScriptRuns,
  updateScript,
} from '@/core/api/client';
import type { DeviceParamSchema } from '@/core/api/types';
import { isAdmin, isOperator } from '@/core/auth/store';
import { fmtAge, fmtDateTime, fmtDuration, fmtTime, riskColorVar, riskLabel } from '@/core/format';
import { nowSec } from '@/core/state/store';
import { ConditionListEditor, TriggerEditor } from './ConditionEditor';
import {
  RHAI_HOST_API_DOCS,
  SCRIPT_TEMPLATES,
  formatStepValueForKey,
  formatTriggerSummary,
  makeUniqueId,
  normalizeRunItem,
  parseRhaiErrorPosition,
  priorityColorVar,
  priorityLabel,
  runOutcomeStyle,
  validateScriptDraft,
  type NormalizedRun,
  type Permissions,
  type Script,
  type ScriptCheck,
  type ScriptDryRun,
  type ScriptItem,
  type ScriptTemplate,
} from './flowsHelpers';
import styles from './ScriptLab.module.css';

interface ScriptLabProps {
  items: ScriptItem[];
  params: DeviceParamSchema[];
  onRefresh: () => Promise<void>;
}

function hasAnyPermissions(p?: Permissions | null): boolean {
  return Boolean(p?.may_command || p?.may_write || p?.may_touch_load);
}

function cloneScript(s: Script): Script {
  return JSON.parse(JSON.stringify(s)) as Script;
}

const LINE_HEIGHT_PX = 21;

export function ScriptLab({ items, params, onRefresh }: ScriptLabProps) {
  const canOperate = isOperator.value;
  const admin = isAdmin.value;

  const [selectedId, setSelectedId] = useState<string | null>(() => items[0]?.id ?? null);
  const [isNew, setIsNew] = useState<boolean>(false);
  const [draft, setDraft] = useState<Script | null>(() =>
    items[0]?.script ? cloneScript(items[0].script) : null,
  );
  const [showTemplates, setShowTemplates] = useState<boolean>(false);
  const [configOpen, setConfigOpen] = useState<boolean>(true);
  const [apiDocsOpen, setApiDocsOpen] = useState<boolean>(false);

  const [busy, setBusy] = useState<boolean>(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [checkBusy, setCheckBusy] = useState<boolean>(false);
  const [syntaxResult, setSyntaxResult] = useState<{
    checkedSource: string;
    result: ScriptCheck;
  } | null>(null);

  const [dryRunBusy, setDryRunBusy] = useState<boolean>(false);
  const [dryRunResult, setDryRunResult] = useState<ScriptDryRun | null>(null);

  const [runs, setRuns] = useState<NormalizedRun[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);

  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedItem = useMemo(
    () => (isNew ? null : items.find((it) => it.id === selectedId) ?? null),
    [items, selectedId, isNew],
  );

  // Un operator non può modificare/cancellare uno script che possiede già permessi
  const serverHasPrivilegedPerms = useMemo(
    () => hasAnyPermissions(selectedItem?.script?.permissions),
    [selectedItem],
  );

  const canModifyCurrent = useMemo(() => {
    if (!canOperate) return false;
    if (admin) return true;
    if (isNew) return true;
    return !serverHasPrivilegedPerms;
  }, [canOperate, admin, isNew, serverHasPrivilegedPerms]);

  useEffect(() => {
    if (isNew) return;
    if (items.length === 0) {
      setSelectedId(null);
      setDraft(null);
      setSyntaxResult(null);
      setDryRunResult(null);
      setRuns([]);
      return;
    }
    const found = items.find((i) => i.id === selectedId) || items[0];
    if (found && found.id !== selectedId) {
      setSelectedId(found.id);
    }
    if (found?.script && (!draft || draft.id !== found.id)) {
      setDraft(cloneScript(found.script));
      setSyntaxResult(null);
    }
  }, [items, isNew]);

  const loadRunsFor = async (id: string) => {
    setRunsLoading(true);
    try {
      const res = await getScriptRuns(id, 30);
      setRuns((res.items || []).map(normalizeRunItem));
    } catch {
      setRuns([]);
    } finally {
      setRunsLoading(false);
    }
  };

  useEffect(() => {
    if (!isNew && selectedId && selectedItem?.script) {
      void loadRunsFor(selectedId);
    } else {
      setRuns([]);
    }
  }, [selectedId, isNew, selectedItem?.script]);

  const existingIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);

  const isDirty = useMemo(() => {
    if (isNew) return true;
    if (!draft || !selectedItem?.script) return false;
    return JSON.stringify(draft) !== JSON.stringify(selectedItem.script);
  }, [isNew, draft, selectedItem]);

  const validationErrors = useMemo(
    () => (draft ? validateScriptDraft(draft) : []),
    [draft],
  );

  const sourceLines = useMemo(() => (draft?.source ?? '').split('\n'), [draft?.source]);
  const sourceBytes = useMemo(
    () => new TextEncoder().encode(draft?.source ?? '').length,
    [draft?.source],
  );

  const activeErrorPos = useMemo(() => {
    if (syntaxResult && !syntaxResult.result.ok) {
      return parseRhaiErrorPosition(syntaxResult.result.error);
    }
    if (dryRunResult?.error) {
      return parseRhaiErrorPosition(dryRunResult.error);
    }
    return null;
  }, [syntaxResult, dryRunResult]);

  const syntaxOutdated = Boolean(
    syntaxResult && draft && syntaxResult.checkedSource !== draft.source,
  );

  const selectSavedScript = (item: ScriptItem) => {
    setIsNew(false);
    setShowTemplates(false);
    setSelectedId(item.id);
    setDraft(item.script ? cloneScript(item.script) : null);
    setSyntaxResult(null);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const startBlankDraft = () => {
    const id = makeUniqueId('nuovo-script', existingIds);
    setIsNew(true);
    setShowTemplates(false);
    setConfigOpen(true);
    setSelectedId(null);
    setDraft({
      id,
      name: 'Nuovo script Rhai',
      trigger: { type: 'threshold', series: 'batt_v', op: '<', value: 12.0, reset: 12.3, for_s: 300 },
      conditions: [],
      cooldown_s: 900,
      permissions: { may_command: false, may_write: false, may_touch_load: false },
      source: `// Script Rhai in sandbox (max 200 ms)\nlet st = state();\nif st == () { return; }\nprint("batt_v=" + st.batt_v + " V · fase=" + st.phase);\n`,
    });
    setSyntaxResult(null);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const insertTemplate = (tpl: ScriptTemplate) => {
    const id = makeUniqueId(tpl.script.suggestedId, existingIds);
    const perms: Permissions = admin
      ? { ...(tpl.script.permissions ?? {}) }
      : { may_command: false, may_write: false, may_touch_load: false };

    setIsNew(true);
    setShowTemplates(false);
    setConfigOpen(true);
    setSelectedId(null);
    setDraft({
      id,
      name: tpl.script.name,
      trigger: JSON.parse(JSON.stringify(tpl.script.trigger)),
      conditions: JSON.parse(JSON.stringify(tpl.script.conditions ?? [])),
      cooldown_s: tpl.script.cooldown_s ?? 0,
      permissions: perms,
      source: tpl.script.source,
    });
    setSyntaxResult(null);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback({
      kind: 'ok',
      text:
        tpl.requiresAdmin && !admin
          ? `Modello «${tpl.title}» inserito senza permessi (solo admin può concedere may_command/may_write).`
          : `Modello «${tpl.title}» caricato nell’editor. Puoi controllare la sintassi prima di salvare.`,
    });
  };

  const handleCheckSyntax = async () => {
    if (!draft) return;
    setCheckBusy(true);
    setFeedback(null);
    try {
      const res = await checkScript(draft.source);
      setSyntaxResult({ checkedSource: draft.source, result: res });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Controllo sintassi non riuscito',
      });
    } finally {
      setCheckBusy(false);
    }
  };

  const handleSave = async (): Promise<string | null> => {
    if (!draft || !canModifyCurrent) return null;
    if (validationErrors.length > 0) {
      setFeedback({ kind: 'err', text: validationErrors[0] });
      return null;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const saved = isNew
        ? await createScript({ ...draft, enabled: false })
        : await updateScript(draft.id, draft);
      setIsNew(false);
      setSelectedId(saved.id);
      if (saved.script) {
        setDraft(cloneScript(saved.script));
      }
      await onRefresh();
      setFeedback({
        kind: 'ok',
        text: isNew
          ? `Script «${saved.id}» salvato (spento finché un admin non lo abilita).`
          : admin
            ? `Script «${saved.id}» aggiornato.`
            : `Script «${saved.id}» aggiornato (rimane spento fino a revisione admin).`,
      });
      return saved.id;
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Salvataggio script non riuscito',
      });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async () => {
    if (!selectedItem || !admin) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = selectedItem.enabled
        ? await disableScript(selectedItem.id)
        : await enableScript(selectedItem.id);
      await onRefresh();
      setFeedback({
        kind: 'ok',
        text: res.enabled ? `Script «${res.id}» abilitato.` : `Script «${res.id}» disabilitato.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Cambio stato non riuscito',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!canModifyCurrent) return;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteScript(id);
      setConfirmDeleteId(null);
      setDryRunResult(null);
      setSyntaxResult(null);
      setSelectedId(null);
      setDraft(null);
      await onRefresh();
      setFeedback({ kind: 'ok', text: `Script «${id}» eliminato.` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Eliminazione script non riuscita',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDryRun = async (saveFirst = false) => {
    let targetId = !isNew ? selectedId : null;
    if (saveFirst && canModifyCurrent) {
      targetId = await handleSave();
    }
    if (!targetId) return;
    setDryRunBusy(true);
    setFeedback(null);
    try {
      const res = await dryRunScript(targetId);
      setDryRunResult(res);
    } catch (err) {
      setDryRunResult(null);
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Esecuzione dry-run non riuscita',
      });
    } finally {
      setDryRunBusy(false);
    }
  };

  const syncScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const jumpToLine = (line: number, col: number | null) => {
    const ta = textareaRef.current;
    if (!ta || !draft) return;
    const lines = draft.source.split('\n');
    const targetIdx = Math.max(0, Math.min(lines.length - 1, line - 1));
    let offset = 0;
    for (let i = 0; i < targetIdx; i += 1) {
      offset += lines[i].length + 1;
    }
    const colOffset = col ? Math.max(0, Math.min(lines[targetIdx].length, col - 1)) : 0;
    const pos = offset + colOffset;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    const desiredTop = Math.max(0, targetIdx * LINE_HEIGHT_PX - 60);
    ta.scrollTop = desiredTop;
    if (gutterRef.current) gutterRef.current.scrollTop = desiredTop;
  };

  const insertSnippet = (snippet: string) => {
    if (!draft || !canModifyCurrent) return;
    const ta = textareaRef.current;
    if (!ta) {
      setDraft({ ...draft, source: `${draft.source}\n${snippet}` });
      return;
    }
    const start = ta.selectionStart ?? draft.source.length;
    const end = ta.selectionEnd ?? draft.source.length;
    const next = draft.source.slice(0, start) + snippet + draft.source.slice(end);
    setDraft({ ...draft, source: next });
    window.requestAnimationFrame(() => {
      ta.focus();
      const cursor = start + snippet.length;
      ta.setSelectionRange(cursor, cursor);
      syncScroll();
    });
  };

  const handleCodeKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && !e.shiftKey && canModifyCurrent && draft) {
      e.preventDefault();
      const ta = e.currentTarget as HTMLTextAreaElement;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = `${draft.source.slice(0, start)}  ${draft.source.slice(end)}`;
      setDraft({ ...draft, source: next });
      window.requestAnimationFrame(() => {
        ta.setSelectionRange(start + 2, start + 2);
      });
    }
  };

  const renderTemplatesGrid = (title: string, subtitle: string) => (
    <div class={styles.emptyHero}>
      <div>
        <div class="label-tech">LABORATORIO RHAI · MODELLI SANDBOX</div>
        <h2 class={styles.emptyTitle}>{title}</h2>
        <p class={styles.emptyDesc}>{subtitle}</p>
      </div>
      <div class={styles.templateGrid}>
        {SCRIPT_TEMPLATES.map((tpl) => (
          <div key={tpl.id} class={styles.templateCard}>
            <div>
              <div
                class={styles.templateBadge}
                style={{ color: tpl.requiresAdmin ? 'var(--risk-danger)' : 'var(--energy-absorb)' }}
              >
                {tpl.badge}
              </div>
              <h3 class={styles.templateTitle}>{tpl.title}</h3>
            </div>
            <p class={styles.templateSummary}>{tpl.summary}</p>
            <button
              type="button"
              class={styles.templateBtn}
              onClick={() => insertTemplate(tpl)}
            >
              Apri nel laboratorio →
            </button>
          </div>
        ))}
      </div>
      {canOperate && (
        <div>
          <button type="button" class={styles.btn} onClick={startBlankDraft}>
            + Nuovo script Rhai da zero
          </button>
        </div>
      )}
    </div>
  );

  const errLineContent =
    activeErrorPos && sourceLines[activeErrorPos.line - 1] !== undefined
      ? sourceLines[activeErrorPos.line - 1]
      : null;

  return (
    <div class={styles.shell}>
      {/* Rail / Strip elenco script */}
      <aside class={styles.rail} aria-label="Elenco script Rhai">
        <div class={styles.railHead}>
          <span class="label-tech">SCRIPT ({items.length})</span>
          <div class={styles.railActions}>
            <button
              type="button"
              class={styles.railBtn}
              onClick={() => setShowTemplates((v) => !v)}
            >
              Modelli
            </button>
            {canOperate && (
              <button
                type="button"
                class={`${styles.railBtn} ${styles.railBtnPrimary}`}
                onClick={startBlankDraft}
              >
                + Nuovo
              </button>
            )}
          </div>
        </div>

        <div class={styles.list}>
          {items.length === 0 && !isNew && (
            <div style={{ padding: '10px', fontSize: '0.8rem', color: 'var(--ink-muted)' }}>
              Nessuno script salvato. Scegli un modello o apri l’editor.
            </div>
          )}
          {isNew && draft && (
            <button
              type="button"
              class={`${styles.listItem} ${styles.listItemActive}`}
              onClick={() => setShowTemplates(false)}
            >
              <div class={styles.listItemTop}>
                <span class={styles.listItemName}>{draft.name || draft.id}</span>
                <span class={styles.statusBadge}>BOZZA</span>
              </div>
              <div class={styles.listItemSub}>
                <span>{draft.id}</span>
                <span>{draft.trigger.type}</span>
              </div>
            </button>
          )}
          {items.map((item) => {
            const active = !isNew && selectedId === item.id;
            const priv = hasAnyPermissions(item.script?.permissions);
            return (
              <button
                key={item.id}
                type="button"
                class={`${styles.listItem} ${active ? styles.listItemActive : ''}`}
                onClick={() => selectSavedScript(item)}
              >
                <div class={styles.listItemTop}>
                  <span class={styles.listItemName}>{item.script?.name || item.id}</span>
                  {item.error ? (
                    <span class={`${styles.statusBadge} ${styles.statusErr}`}>ERR</span>
                  ) : (
                    <span
                      class={`${styles.statusBadge} ${item.enabled ? styles.statusOn : ''}`}
                    >
                      {item.enabled ? 'ON' : 'OFF'}
                    </span>
                  )}
                </div>
                <div class={styles.listItemSub}>
                  <span>{item.id}</span>
                  <span>
                    {item.script?.trigger.type ?? '—'}
                    {priv ? ' · PERM' : ''}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Banco di lavoro IDE + Console */}
      <div class={styles.workbench}>
        {feedback && (
          <div class={feedback.kind === 'ok' ? styles.feedbackOk : styles.feedbackErr}>
            {feedback.text}
          </div>
        )}

        {showTemplates &&
          renderTemplatesGrid(
            'Modelli pronti per il laboratorio Rhai',
            'Gli script girano in sandbox isolata (max 200 ms, nessuna rete o file) sugli stessi trigger delle regole.',
          )}

        {!showTemplates && items.length === 0 && !draft &&
          renderTemplatesGrid(
            'Nessuno script Rhai configurato',
            'Scrivi logica personalizzata sullo stato in tempo reale e sullo storico di 24 ore. Inserisci un modello di partenza oppure controlla la sintassi liberamente.',
          )}

        {!showTemplates && selectedItem?.error && !isNew && (
          <div class={styles.feedbackErr}>
            <strong>Script salvato non leggibile ({selectedItem.id})</strong>
            <span>{selectedItem.error}</span>
          </div>
        )}

        {!showTemplates && draft && (
          <>
            {/* Configurazione metadati, trigger, condizioni e permessi */}
            <section class={styles.panel} aria-label="Configurazione script">
              <div class={styles.metaGrid}>
                <div class={styles.field}>
                  <label class={styles.fieldLabel}>ID univoco (a-z, 0-9, _ -)</label>
                  <input
                    type="text"
                    class={`${styles.input} mono`}
                    value={draft.id}
                    disabled={!isNew || !canModifyCurrent}
                    maxLength={64}
                    onInput={(e) =>
                      setDraft({
                        ...draft,
                        id: (e.target as HTMLInputElement).value.toLowerCase(),
                      })
                    }
                  />
                </div>
                <div class={styles.field}>
                  <label class={styles.fieldLabel}>Nome script</label>
                  <input
                    type="text"
                    class={styles.input}
                    value={draft.name ?? ''}
                    disabled={!canModifyCurrent}
                    maxLength={80}
                    onInput={(e) =>
                      setDraft({ ...draft, name: (e.target as HTMLInputElement).value })
                    }
                  />
                </div>
                <div class={styles.field}>
                  <label class={styles.fieldLabel}>
                    Cooldown (s) · {fmtDuration(draft.cooldown_s ?? 0)}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={60}
                    class={`${styles.input} tnum`}
                    value={draft.cooldown_s ?? 0}
                    disabled={!canModifyCurrent}
                    onInput={(e) => {
                      const v = Math.max(0, Math.round(Number((e.target as HTMLInputElement).value)));
                      if (Number.isFinite(v)) setDraft({ ...draft, cooldown_s: v });
                    }}
                  />
                </div>
              </div>

              <div class={styles.configToggleRow}>
                <span class={styles.configSummary}>
                  TRIGGER: {formatTriggerSummary(draft.trigger)} · CONDIZIONI:{' '}
                  {(draft.conditions ?? []).length}
                </span>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {!isNew && selectedItem && (
                    <button
                      type="button"
                      class={styles.railBtn}
                      disabled={!admin || busy}
                      onClick={() => void handleToggleEnabled()}
                    >
                      {selectedItem.enabled ? 'Disabilita (Admin)' : 'Abilita (Admin)'}
                    </button>
                  )}
                  <button
                    type="button"
                    class={styles.railBtn}
                    onClick={() => setConfigOpen((v) => !v)}
                    aria-expanded={configOpen}
                  >
                    {configOpen ? 'Comprimi trigger & permessi' : 'Configura trigger & permessi'}
                  </button>
                </div>
              </div>

              {configOpen && (
                <div class={styles.configBody}>
                  <div class={styles.field}>
                    <span class={styles.fieldLabel}>Trigger di attivazione</span>
                    <TriggerEditor
                      trigger={draft.trigger}
                      disabled={!canModifyCurrent}
                      onChange={(trigger) => setDraft({ ...draft, trigger })}
                    />
                  </div>

                  <div class={styles.field}>
                    <span class={styles.fieldLabel}>
                      Condizioni aggiuntive ({(draft.conditions ?? []).length})
                    </span>
                    <ConditionListEditor
                      conditions={draft.conditions ?? []}
                      disabled={!canModifyCurrent}
                      onChange={(conditions) => setDraft({ ...draft, conditions })}
                    />
                  </div>

                  <div class={styles.field}>
                    <span class={styles.fieldLabel}>
                      Permessi di esecuzione ({admin ? 'Admin' : 'Solo Admin'})
                    </span>
                    <div class={styles.permGrid}>
                      {(
                        [
                          {
                            key: 'may_command',
                            title: 'may_command',
                            desc: 'Permette plan() con passi command (C0).',
                          },
                          {
                            key: 'may_write',
                            title: 'may_write',
                            desc: 'Permette plan() con scritture registri (D0).',
                          },
                          {
                            key: 'may_touch_load',
                            title: 'may_touch_load',
                            desc: 'Autorizza azioni sul carico LOAD (bloccato da interblocco sito).',
                          },
                        ] as const
                      ).map((perm) => {
                        const checked = Boolean(draft.permissions?.[perm.key]);
                        const locked = !admin || !canModifyCurrent;
                        return (
                          <label
                            key={perm.key}
                            class={`${styles.permCard} ${locked ? styles.permCardLocked : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={locked}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  permissions: {
                                    ...(draft.permissions ?? {}),
                                    [perm.key]: (e.target as HTMLInputElement).checked,
                                  },
                                })
                              }
                            />
                            <div>
                              <div class={styles.permTitle}>{perm.title}</div>
                              <div class={styles.permDesc}>{perm.desc}</div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {!canOperate && (
                <p class={styles.roleNote}>
                  Ruolo viewer: puoi controllare la sintassi nella sandbox, eseguire il dry-run e leggere i giri in sola lettura.
                </p>
              )}
              {canOperate && !admin && serverHasPrivilegedPerms && !isNew && (
                <p class={styles.roleNote}>
                  Questo script possiede permessi privilegiati: solo un admin può modificarlo o eliminarlo. Puoi comunque controllarne la sintassi e fare dry-run.
                </p>
              )}
              {canOperate && !admin && (!serverHasPrivilegedPerms || isNew) && (
                <p class={styles.roleNote}>
                  Ruolo operator: puoi creare e modificare script di sola notifica (nessun permesso di comando/scrittura). Dopo il salvataggio restano spenti finché un admin non li abilita.
                </p>
              )}

              {validationErrors.length > 0 && (
                <div class={styles.feedbackErr}>
                  {validationErrors.map((err, i) => (
                    <span key={i}>▲ {err}</span>
                  ))}
                </div>
              )}

              <div class={styles.commandBar}>
                <button
                  type="button"
                  class={`${styles.btn} ${styles.btnCheck}`}
                  disabled={checkBusy || !draft.source.trim()}
                  onClick={() => void handleCheckSyntax()}
                >
                  {checkBusy ? 'Verifica…' : 'Controlla sintassi'}
                </button>

                {canModifyCurrent && (
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={busy || (!isNew && !isDirty) || validationErrors.length > 0}
                    onClick={() => void handleSave()}
                  >
                    {busy ? 'Salvataggio…' : isNew ? 'Crea script' : 'Salva modifiche'}
                  </button>
                )}

                <button
                  type="button"
                  class={styles.btn}
                  disabled={
                    dryRunBusy ||
                    busy ||
                    (isNew && !canModifyCurrent) ||
                    (isDirty && (!canModifyCurrent || validationErrors.length > 0))
                  }
                  onClick={() => void handleDryRun(isDirty)}
                >
                  {dryRunBusy
                    ? 'Dry-Run in corso…'
                    : isDirty && canModifyCurrent
                      ? 'Salva e Dry-Run'
                      : 'Dry-Run Console'}
                </button>

                {canModifyCurrent && !isNew && selectedId && (
                  confirmDeleteId === selectedId ? (
                    <>
                      <button
                        type="button"
                        class={`${styles.btn} ${styles.btnDanger}`}
                        disabled={busy}
                        onClick={() => void handleDelete(selectedId)}
                      >
                        Conferma elimina
                      </button>
                      <button
                        type="button"
                        class={styles.btn}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Annulla
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      class={`${styles.btn} ${styles.btnDanger}`}
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(selectedId)}
                    >
                      Elimina
                    </button>
                  )
                )}
              </div>
            </section>

            {/* Editor Rhai con numerazione righe sincronizzata */}
            <section class={styles.editorSection} aria-label="Editor sorgente Rhai">
              <div class={styles.editorToolbar}>
                <div class={styles.editorStats}>
                  <span class="label-tech">SORGENTE RHAI</span>
                  <span class="tnum">RIGHE: {sourceLines.length}</span>
                  <span class="tnum">
                    DIM: {sourceBytes} / 16384 B
                  </span>
                  {activeErrorPos && (
                    <span style={{ color: 'var(--risk-critical)', fontWeight: 600 }}>
                      ERR @ R{activeErrorPos.line}
                      {activeErrorPos.col ? `:C${activeErrorPos.col}` : ''}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  class={styles.railBtn}
                  onClick={() => setApiDocsOpen((v) => !v)}
                  aria-expanded={apiDocsOpen}
                >
                  {apiDocsOpen ? 'Nascondi API sandbox' : 'API sandbox Rhai'}
                </button>
              </div>

              {apiDocsOpen && (
                <div class={styles.apiSheet}>
                  {RHAI_HOST_API_DOCS.map((doc) => (
                    <button
                      key={doc.signature}
                      type="button"
                      class={styles.apiChipBtn}
                      disabled={!canModifyCurrent}
                      onClick={() => insertSnippet(doc.snippet)}
                      title={canModifyCurrent ? 'Inserisci snippet alla posizione del cursore' : undefined}
                    >
                      <span class={styles.apiSig}>{doc.signature}</span>
                      <span class={styles.apiDesc}>{doc.desc}</span>
                    </button>
                  ))}
                </div>
              )}

              <div class={styles.codeFrame}>
                <div ref={gutterRef} class={styles.gutter} aria-hidden="true">
                  {sourceLines.map((_, idx) => {
                    const lineNo = idx + 1;
                    const isErr = activeErrorPos?.line === lineNo;
                    return (
                      <div
                        key={lineNo}
                        class={`${styles.gutterLine} ${isErr ? styles.gutterLineErr : ''} tnum`}
                      >
                        {lineNo}
                      </div>
                    );
                  })}
                </div>
                <textarea
                  ref={textareaRef}
                  class={styles.codeInput}
                  value={draft.source}
                  readOnly={!canModifyCurrent}
                  spellcheck={false}
                  autoComplete="off"
                  autoCapitalize="off"
                  wrap="off"
                  aria-label="Codice sorgente Rhai"
                  onScroll={syncScroll}
                  onKeyDown={handleCodeKeyDown}
                  onInput={(e) =>
                    setDraft({ ...draft, source: (e.target as HTMLTextAreaElement).value })
                  }
                />
              </div>

              {syntaxResult && syntaxResult.result.ok && (
                <div class={styles.syntaxBannerOk}>
                  <span>
                    ✓ Sintassi Rhai valida nella sandbox
                    {syntaxOutdated ? ' (sorgente modificato dopo il controllo)' : ''}
                  </span>
                </div>
              )}

              {syntaxResult && !syntaxResult.result.ok && (
                <div class={styles.syntaxBannerErr} role="alert">
                  <div class={styles.syntaxErrHead}>
                    <span class={styles.syntaxErrBadge}>
                      ✕ ERRORE DI SINTASSI
                      {activeErrorPos
                        ? ` · RIGA ${activeErrorPos.line}${activeErrorPos.col ? `, COLONNA ${activeErrorPos.col}` : ''}`
                        : ''}
                      {syntaxOutdated ? ' · (bozza modificata)' : ''}
                    </span>
                    {activeErrorPos && (
                      <button
                        type="button"
                        class={styles.railBtn}
                        onClick={() => jumpToLine(activeErrorPos.line, activeErrorPos.col)}
                      >
                        Vai alla riga {activeErrorPos.line}
                      </button>
                    )}
                  </div>
                  <p class={styles.syntaxErrMsg}>
                    {syntaxResult.result.error || 'Errore di compilazione sconosciuto'}
                  </p>
                  {errLineContent !== null && activeErrorPos && (
                    <pre class={styles.syntaxCaretBox}>
                      {`${String(activeErrorPos.line).padStart(3, ' ')} | ${errLineContent}\n`}
                      {activeErrorPos.col
                        ? `    | ${' '.repeat(Math.max(0, activeErrorPos.col - 1))}`
                        : ''}
                      {activeErrorPos.col ? <span class={styles.caretMark}>^</span> : null}
                    </pre>
                  )}
                </div>
              )}
            </section>

            {/* Console Tecnica Dry-Run e Giri */}
            <div class={styles.resultsGrid}>
              <section class={styles.consolePanel} aria-label="Console Dry-Run Rhai">
                <div class={styles.consoleHeader}>
                  <span class="label-tech">CONSOLE DRY-RUN SANDBOX</span>
                  {dryRunResult && (
                    <div class={styles.consoleMetrics}>
                      <span
                        class={`${styles.statusBadge} ${
                          dryRunResult.error ? styles.statusErr : styles.statusOn
                        }`}
                      >
                        {dryRunResult.error ? 'ERRORE' : 'OK'}
                      </span>
                      <span class="tnum">
                        {dryRunResult.elapsed_ms != null
                          ? `${dryRunResult.elapsed_ms} ms / 200 ms`
                          : '— ms'}
                      </span>
                      <span>·</span>
                      <span class="tnum">{fmtTime(dryRunResult.at)}</span>
                    </div>
                  )}
                </div>

                <div class={styles.consoleBody}>
                  {!dryRunResult ? (
                    <p class={styles.roleNote}>
                      Premi «Dry-Run Console» per eseguire lo script in sandbox sulle letture attuali senza inviare notifiche o comandi reali.
                    </p>
                  ) : (
                    <>
                      {dryRunResult.error && (
                        <div class={styles.feedbackErr}>
                          <strong>Errore esecuzione sandbox</strong>
                          <span>{dryRunResult.error}</span>
                        </div>
                      )}

                      <div class={styles.consoleBlock}>
                        <span class="label-tech">LOG PRINT / DEBUG ({dryRunResult.log.length})</span>
                        {dryRunResult.log.length === 0 ? (
                          <span style={{ color: 'var(--ink-muted)' }}>(nessun output su log)</span>
                        ) : (
                          dryRunResult.log.map((line, i) => (
                            <div key={i} class={styles.logLine}>
                              <span class={`${styles.logNum} tnum`}>
                                {String(i + 1).padStart(2, '0')} &gt;
                              </span>
                              <span>{line}</span>
                            </div>
                          ))
                        )}
                      </div>

                      <div class={styles.consoleBlock}>
                        <span class="label-tech">
                          NOTIFICHE ACCODATE ({dryRunResult.notices.length})
                        </span>
                        {dryRunResult.notices.length === 0 ? (
                          <span style={{ color: 'var(--ink-muted)' }}>(nessuna notifica emessa)</span>
                        ) : (
                          dryRunResult.notices.map((n, i) => {
                            const prio = typeof n.priority === 'string' ? n.priority : 'default';
                            const title = typeof n.title === 'string' ? n.title : 'Notifica';
                            const body = typeof n.body === 'string' ? n.body : '';
                            return (
                              <div
                                key={i}
                                class={styles.noticeItem}
                                style={
                                  { '--notice-accent': priorityColorVar(prio) } as Record<
                                    string,
                                    string
                                  >
                                }
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                                  <strong>{title}</strong>
                                  <span style={{ color: priorityColorVar(prio), fontSize: '0.7rem' }}>
                                    {priorityLabel(prio)}
                                  </span>
                                </div>
                                {body && <span style={{ color: 'var(--ink-secondary)' }}>{body}</span>}
                              </div>
                            );
                          })
                        )}
                      </div>

                      <div class={styles.consoleBlock}>
                        <span class="label-tech">
                          PIANI GENERATI ({dryRunResult.plans.length})
                        </span>
                        {dryRunResult.plans.length === 0 ? (
                          <span style={{ color: 'var(--ink-muted)' }}>(nessuna chiamata plan())</span>
                        ) : (
                          dryRunResult.plans.map((p, i) => (
                            <div key={i} class={styles.planBox}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                                <span>plan #{p.id}</span>
                                <span style={{ color: riskColorVar(p.class) }}>
                                  {riskLabel(p.class)}
                                </span>
                              </div>
                              {p.warnings.map((w, wi) => (
                                <span key={wi} style={{ color: 'var(--risk-caution)' }}>
                                  ▲ {w}
                                </span>
                              ))}
                              {p.steps.map((st, si) => (
                                <span key={si} class="tnum" style={{ color: 'var(--ink-secondary)' }}>
                                  • {st.key || `step ${si + 1}`}:{' '}
                                  {formatStepValueForKey(st.key, st.before, params)} →{' '}
                                  {formatStepValueForKey(st.key, st.after, params)}
                                </span>
                              ))}
                            </div>
                          ))
                        )}
                      </div>

                      <div class={styles.consoleBlock}>
                        <span class="label-tech">PIANO PASSATO AD APPLY()</span>
                        {!dryRunResult.apply ? (
                          <span style={{ color: 'var(--ink-muted)' }}>(nessun apply() richiesto)</span>
                        ) : (
                          <div class={`${styles.planBox} ${styles.planApplyBox}`}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                              <strong>apply(#{dryRunResult.apply.id})</strong>
                              <span style={{ color: riskColorVar(dryRunResult.apply.class) }}>
                                {riskLabel(dryRunResult.apply.class)}
                              </span>
                            </div>
                            {dryRunResult.apply.steps.map((st, si) => (
                              <span key={si} class="tnum">
                                → {st.key || `step ${si + 1}`}:{' '}
                                {formatStepValueForKey(st.key, st.before, params)} →{' '}
                                {formatStepValueForKey(st.key, st.after, params)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </section>

              <section class={styles.runsPanel} aria-label="Giri dello script">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span class="label-tech">GIRI SCRIPT ({runs.length})</span>
                  {!isNew && selectedId && (
                    <button
                      type="button"
                      class={styles.railBtn}
                      disabled={runsLoading}
                      onClick={() => void loadRunsFor(selectedId)}
                    >
                      {runsLoading ? '…' : 'Aggiorna'}
                    </button>
                  )}
                </div>

                {isNew ? (
                  <p class={styles.roleNote}>Salva lo script per registrarne i giri dal motore.</p>
                ) : runs.length === 0 ? (
                  <p class={styles.roleNote}>Nessun giro registrato finora per questo script.</p>
                ) : (
                  <div>
                    {runs.map((r) => {
                      const badge = runOutcomeStyle(r.outcome);
                      return (
                        <div key={r.id} class={styles.runItem}>
                          <div class={styles.runTop}>
                            <span style={{ color: badge.color, fontWeight: 600 }}>{badge.label}</span>
                            <span class="tnum" style={{ color: 'var(--ink-muted)' }}>
                              {fmtDateTime(r.ts)} · {fmtAge(Math.max(0, nowSec.value - r.ts))}
                            </span>
                          </div>
                          {r.detail && <p class={styles.runDetail}>{r.detail}</p>}
                          {r.actionIds.length > 0 && (
                            <div class="label-tech tnum">
                              AZIONI: {r.actionIds.map((id) => `#${id}`).join(', ')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
