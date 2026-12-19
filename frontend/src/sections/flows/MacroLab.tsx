import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  ApiError,
  createMacro,
  deleteMacro,
  disableMacro,
  dryRunMacro,
  enableMacro,
  getMacroRuns,
  updateMacro,
} from '@/core/api/client';
import type { DeviceCommandSchema, DeviceParamSchema } from '@/core/api/types';
import { isAdmin, isOperator } from '@/core/auth/store';
import { fmtAge, fmtDateTime, fmtDuration, fmtParamValue, riskColorVar, riskLabel } from '@/core/format';
import { openPlanFromMacro } from '@/core/plan/engine';
import { nowSec, subscribeRuleEvents } from '@/core/state/store';
import { ConditionEditor } from './ConditionEditor';
import {
  MACRO_TEMPLATES,
  PRIORITY_OPTIONS,
  describeMacroStep,
  formatConditionSummary,
  formatRawToWriteInput,
  formatStepValueForKey,
  formatWriteInputToRaw,
  makeUniqueId,
  normalizeRunItem,
  runOutcomeStyle,
  validateMacroDraft,
  type Condition,
  type Macro,
  type MacroDryRun,
  type MacroItem,
  type MacroStep,
  type MacroTemplate,
  type NormalizedRun,
  type Priority,
} from './flowsHelpers';
import styles from './MacroLab.module.css';

interface MacroLabProps {
  items: MacroItem[];
  commands: DeviceCommandSchema[];
  params: DeviceParamSchema[];
  schemaUnavailableNote: string | null;
  onRefresh: () => Promise<void>;
}

function defaultStepFor(
  type: MacroStep['type'],
  commands: DeviceCommandSchema[],
  params: DeviceParamSchema[],
): MacroStep {
  switch (type) {
    case 'command': {
      const firstCmd = commands.find((c) => c.key === 'backlight') || commands[0];
      return {
        type: 'command',
        key: firstCmd?.key || 'backlight',
        duration_s: firstCmd?.timed_only ? 300 : null,
      };
    }
    case 'write': {
      const firstParam = params.find((p) => p.key === 'float_voltage') || params[0];
      const val =
        firstParam?.current ??
        firstParam?.effective_min ??
        1380;
      return {
        type: 'write',
        key: firstParam?.key || 'float_voltage',
        value: val,
      };
    }
    case 'wait':
      return { type: 'wait', seconds: 10 };
    case 'expect':
      return {
        type: 'expect',
        condition: { type: 'series', series: 'batt_v', op: '>=', value: 12.0 },
      };
    case 'notify':
      return {
        type: 'notify',
        priority: 'default',
        title: 'Esito sequenza cancello',
        body: '',
      };
  }
}

function cloneMacro(m: Macro): Macro {
  return JSON.parse(JSON.stringify(m)) as Macro;
}

export function MacroLab({
  items,
  commands,
  params,
  schemaUnavailableNote,
  onRefresh,
}: MacroLabProps) {
  const canEdit = isOperator.value;
  const admin = isAdmin.value;

  const [selectedId, setSelectedId] = useState<string | null>(() => items[0]?.id ?? null);
  const [isNew, setIsNew] = useState<boolean>(false);
  const [draft, setDraft] = useState<Macro | null>(() =>
    items[0]?.macro ? cloneMacro(items[0].macro) : null,
  );
  const [expandedStep, setExpandedStep] = useState<number | null>(0);
  const [showTemplates, setShowTemplates] = useState<boolean>(false);

  const [busy, setBusy] = useState<boolean>(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [dryRunResult, setDryRunResult] = useState<MacroDryRun | null>(null);
  const [dryRunBusy, setDryRunBusy] = useState<boolean>(false);
  const [runs, setRuns] = useState<NormalizedRun[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);

  const selectedItem = useMemo(
    () => (isNew ? null : items.find((it) => it.id === selectedId) ?? null),
    [items, selectedId, isNew],
  );

  // Sincronizza selezione quando cambia la lista dal backend
  useEffect(() => {
    if (isNew) return;
    if (items.length === 0) {
      setSelectedId(null);
      setDraft(null);
      setDryRunResult(null);
      setRuns([]);
      return;
    }
    const found = items.find((i) => i.id === selectedId) || items[0];
    if (found && found.id !== selectedId) {
      setSelectedId(found.id);
    }
    if (found?.macro && (!draft || draft.id !== found.id)) {
      setDraft(cloneMacro(found.macro));
      setExpandedStep(0);
    }
  }, [items, isNew]);

  const loadRunsFor = async (id: string) => {
    setRunsLoading(true);
    try {
      const res = await getMacroRuns(id, 30);
      setRuns((res.items || []).map(normalizeRunItem));
    } catch {
      setRuns([]);
    } finally {
      setRunsLoading(false);
    }
  };

  useEffect(() => {
    if (!isNew && selectedId && selectedItem?.macro) {
      void loadRunsFor(selectedId);
    } else {
      setRuns([]);
    }
  }, [selectedId, isNew, selectedItem?.macro]);

  // Aggiorna i giri in tempo reale quando arriva un evento SSE della macro selezionata
  useEffect(() => {
    if (isNew || !selectedId) return;
    return subscribeRuleEvents((ev) => {
      if (ev.macro_id === selectedId) {
        void loadRunsFor(selectedId);
      }
    });
  }, [selectedId, isNew]);

  const existingIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);

  const isDirty = useMemo(() => {
    if (isNew) return true;
    if (!draft || !selectedItem?.macro) return false;
    return JSON.stringify(draft) !== JSON.stringify(selectedItem.macro);
  }, [isNew, draft, selectedItem]);

  const validationErrors = useMemo(
    () => (draft ? validateMacroDraft(draft) : []),
    [draft],
  );

  const totalWaitS = useMemo(
    () =>
      (draft?.steps ?? []).reduce(
        (acc, s) => (s.type === 'wait' && Number.isFinite(s.seconds) ? acc + s.seconds : acc),
        0,
      ),
    [draft],
  );

  const selectSavedMacro = (item: MacroItem) => {
    setIsNew(false);
    setShowTemplates(false);
    setSelectedId(item.id);
    setDraft(item.macro ? cloneMacro(item.macro) : null);
    setExpandedStep(0);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const startBlankDraft = () => {
    const id = makeUniqueId('nuova-macro', existingIds);
    setIsNew(true);
    setShowTemplates(false);
    setSelectedId(null);
    setDraft({
      id,
      name: 'Nuova sequenza',
      steps: [
        defaultStepFor('command', commands, params),
        defaultStepFor('wait', commands, params),
        defaultStepFor('notify', commands, params),
      ],
    });
    setExpandedStep(0);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback(null);
  };

  const insertTemplate = (tpl: MacroTemplate) => {
    const id = makeUniqueId(tpl.macro.suggestedId, existingIds);
    setIsNew(true);
    setShowTemplates(false);
    setSelectedId(null);
    setDraft({
      id,
      name: tpl.macro.name,
      steps: cloneMacro({ id, steps: tpl.macro.steps }).steps,
    });
    setExpandedStep(0);
    setDryRunResult(null);
    setConfirmDeleteId(null);
    setFeedback({
      kind: 'ok',
      text: canEdit
        ? `Modello «${tpl.title}» caricato in bozza. Controlla i nodi e premi Crea macro per salvarlo.`
        : `Anteprima del modello «${tpl.title}» caricata (sola lettura per il ruolo viewer).`,
    });
  };

  const updateStepAt = (idx: number, next: MacroStep) => {
    if (!draft) return;
    setDraft({
      ...draft,
      steps: draft.steps.map((s, i) => (i === idx ? next : s)),
    });
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    if (!draft) return;
    const target = idx + dir;
    if (target < 0 || target >= draft.steps.length) return;
    const copy = [...draft.steps];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    setDraft({ ...draft, steps: copy });
    setExpandedStep(target);
  };

  const removeStepAt = (idx: number) => {
    if (!draft) return;
    const nextSteps = draft.steps.filter((_, i) => i !== idx);
    setDraft({ ...draft, steps: nextSteps });
    setExpandedStep(nextSteps.length > 0 ? Math.min(idx, nextSteps.length - 1) : null);
  };

  const appendStep = (type: MacroStep['type']) => {
    if (!draft || draft.steps.length >= 50) return;
    const nextSteps = [...draft.steps, defaultStepFor(type, commands, params)];
    setDraft({ ...draft, steps: nextSteps });
    setExpandedStep(nextSteps.length - 1);
  };

  const handleSave = async (): Promise<string | null> => {
    if (!draft || !canEdit) return null;
    if (validationErrors.length > 0) {
      setFeedback({ kind: 'err', text: validationErrors[0] });
      return null;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const saved = isNew
        ? await createMacro({ ...draft, enabled: false })
        : await updateMacro(draft.id, draft);
      setIsNew(false);
      setSelectedId(saved.id);
      if (saved.macro) {
        setDraft(cloneMacro(saved.macro));
      }
      await onRefresh();
      setFeedback({
        kind: 'ok',
        text: isNew
          ? `Macro «${saved.id}» creata (spenta finché un admin non la abilita).`
          : admin
            ? `Macro «${saved.id}» aggiornata.`
            : `Macro «${saved.id}» aggiornata (rimane spenta fino a revisione admin).`,
      });
      return saved.id;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Salvataggio macro non riuscito';
      setFeedback({ kind: 'err', text: msg });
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
        ? await disableMacro(selectedItem.id)
        : await enableMacro(selectedItem.id);
      await onRefresh();
      setFeedback({
        kind: 'ok',
        text: res.enabled
          ? `Macro «${res.id}» abilitata per le regole automatiche.`
          : `Macro «${res.id}» disabilitata.`,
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
    if (!canEdit) return;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteMacro(id);
      setConfirmDeleteId(null);
      setDryRunResult(null);
      setSelectedId(null);
      setDraft(null);
      await onRefresh();
      setFeedback({ kind: 'ok', text: `Macro «${id}» eliminata.` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Eliminazione macro non riuscita',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDryRun = async (saveFirst = false) => {
    let targetId = !isNew ? selectedId : null;
    if (saveFirst && canEdit) {
      targetId = await handleSave();
    }
    if (!targetId) return;
    setDryRunBusy(true);
    setFeedback(null);
    try {
      const res = await dryRunMacro(targetId);
      setDryRunResult(res);
    } catch (err) {
      setDryRunResult(null);
      setFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Prova a secco macro non riuscita',
      });
    } finally {
      setDryRunBusy(false);
    }
  };

  const handleExecuteMacro = async () => {
    if (!canEdit || !draft) return;
    let targetId = !isNew ? selectedId : null;
    if (isDirty) {
      targetId = await handleSave();
    }
    if (!targetId) return;
    await openPlanFromMacro(targetId, {
      title: `Esegui macro: ${draft.name || targetId}`,
      subtitle: `${draft.steps.length} nodi sequenziali · piano e conferma dal regolatore`,
      onDone: () => {
        void loadRunsFor(targetId!);
      },
    });
  };

  const renderTemplatesGrid = (title: string, subtitle: string) => (
    <div class={styles.emptyHero}>
      <div>
        <div class="label-tech">BINARIO MACRO · MODELLI DI PARTENZA</div>
        <h2 class={styles.emptyTitle}>{title}</h2>
        <p class={styles.emptyDesc}>{subtitle}</p>
      </div>
      <div class={styles.templateGrid}>
        {MACRO_TEMPLATES.map((tpl) => {
          const accent = riskColorVar(tpl.risk);
          return (
            <div key={tpl.id} class={styles.templateCard}>
              <div>
                <div class={styles.templateBadge} style={{ color: accent }}>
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
                Inserisci nel binario →
              </button>
            </div>
          );
        })}
      </div>
      {canEdit && (
        <div>
          <button type="button" class={styles.btn} onClick={startBlankDraft}>
            + Crea macro vuota da zero
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div class={styles.shell}>
      {/* Rail / Strip elenco macro */}
      <aside class={styles.rail} aria-label="Elenco macro">
        <div class={styles.railHead}>
          <span class="label-tech">MACRO ({items.length})</span>
          <div class={styles.railActions}>
            <button
              type="button"
              class={styles.railBtn}
              onClick={() => setShowTemplates((v) => !v)}
            >
              Modelli
            </button>
            {canEdit && (
              <button
                type="button"
                class={`${styles.railBtn} ${styles.railBtnPrimary}`}
                onClick={startBlankDraft}
              >
                + Nuova
              </button>
            )}
          </div>
        </div>

        <div class={styles.list}>
          {items.length === 0 && !isNew && (
            <div style={{ padding: '10px', fontSize: '0.8rem', color: 'var(--ink-muted)' }}>
              Nessuna macro salvata. Scegli un modello o creane una nuova.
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
                <span class="tnum">{draft.steps.length} nodi</span>
              </div>
            </button>
          )}
          {items.map((item) => {
            const active = !isNew && selectedId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                class={`${styles.listItem} ${active ? styles.listItemActive : ''}`}
                onClick={() => selectSavedMacro(item)}
              >
                <div class={styles.listItemTop}>
                  <span class={styles.listItemName}>{item.macro?.name || item.id}</span>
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
                  <span class="tnum">{item.macro ? `${item.macro.steps.length} nodi` : 'corrotta'}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Banco di lavoro binario sequenziale */}
      <div class={styles.workbench}>
        {schemaUnavailableNote && (
          <div class={styles.roleNote}>
            Nota schema dispositivo: {schemaUnavailableNote}. Uso elenco comandi e parametri di base.
          </div>
        )}

        {feedback && (
          <div class={feedback.kind === 'ok' ? styles.feedbackOk : styles.feedbackErr}>
            {feedback.text}
          </div>
        )}

        {showTemplates &&
          renderTemplatesGrid(
            'Modelli pronti per il binario macro',
            'Ogni macro contiene almeno un passo COMMAND o WRITE e può intrecciare attese (WAIT), verifiche (EXPECT) e notifiche (NOTIFY).',
          )}

        {!showTemplates && items.length === 0 && !draft &&
          renderTemplatesGrid(
            'Nessuna macro configurata',
            'Le macro combinano comandi al regolatore, attese controllate e verifiche sullo stato B3 in un piano unico. Inserisci un modello con un tocco per iniziare.',
          )}

        {!showTemplates && selectedItem?.error && !isNew && (
          <div class={styles.feedbackErr}>
            <strong>Macro salvata non leggibile ({selectedItem.id})</strong>
            <span>{selectedItem.error}</span>
          </div>
        )}

        {!showTemplates && draft && (
          <>
            {/* Testata macro */}
            <section class={styles.metaPanel} aria-label="Dettagli macro">
              <div class={styles.metaGrid}>
                <div class={styles.field}>
                  <label class={styles.fieldLabel}>ID univoco (a-z, 0-9, _ -)</label>
                  <input
                    type="text"
                    class={`${styles.input} mono`}
                    value={draft.id}
                    disabled={!isNew || !canEdit}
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
                  <label class={styles.fieldLabel}>Nome descrittivo</label>
                  <input
                    type="text"
                    class={styles.input}
                    value={draft.name ?? ''}
                    disabled={!canEdit}
                    maxLength={80}
                    placeholder="Es. Controllo notturno e avviso"
                    onInput={(e) =>
                      setDraft({ ...draft, name: (e.target as HTMLInputElement).value })
                    }
                  />
                </div>
              </div>

              <div class={styles.telemetryStrip}>
                <div class={styles.metricsRow}>
                  <span class="tnum">NODI: {draft.steps.length}/50</span>
                  <span>·</span>
                  <span class={`tnum ${totalWaitS > 60 ? styles.metricWarn : ''}`}>
                    ATTESE: {fmtDuration(totalWaitS)} / 10 min
                    {totalWaitS > 60 ? ' (>60s: non avviabile da regola)' : ''}
                  </span>
                  <span>·</span>
                  <span>
                    STATO:{' '}
                    {isNew
                      ? 'BOZZA NUOVA'
                      : isDirty
                        ? 'MODIFICHE NON SALVATE'
                        : selectedItem?.enabled
                          ? 'ABILITATA'
                          : 'SPENTA'}
                  </span>
                </div>

                {!isNew && selectedItem && (
                  <button
                    type="button"
                    class={styles.btn}
                    disabled={!admin || busy}
                    onClick={() => void handleToggleEnabled()}
                    title={
                      admin
                        ? 'Abilita o disabilita l’uso da regole automatiche'
                        : 'Solo un admin può abilitare/disabilitare'
                    }
                  >
                    {selectedItem.enabled ? 'Disabilita (Admin)' : 'Abilita (Admin)'}
                  </button>
                )}
              </div>

              {!canEdit && (
                <p class={styles.roleNote}>
                  Ruolo viewer: puoi ispezionare i nodi, lanciare la prova a secco e leggere i giri.
                </p>
              )}
              {canEdit && !admin && (
                <p class={styles.roleNote}>
                  Ruolo operator: puoi creare, modificare ed eseguire macro manualmente; dopo ogni salvataggio restano spente finché un admin non le abilita.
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
                {canEdit && (
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={busy || (!isNew && !isDirty) || validationErrors.length > 0}
                    onClick={() => void handleSave()}
                  >
                    {busy ? 'Salvataggio…' : isNew ? 'Crea macro' : 'Salva modifiche'}
                  </button>
                )}

                <button
                  type="button"
                  class={styles.btn}
                  disabled={dryRunBusy || busy || (isNew && !canEdit) || (isDirty && validationErrors.length > 0)}
                  onClick={() => void handleDryRun(isDirty)}
                >
                  {dryRunBusy
                    ? 'Simulazione…'
                    : isDirty && canEdit
                      ? 'Salva e prova a secco'
                      : 'Prova a secco'}
                </button>

                {canEdit && (
                  <button
                    type="button"
                    class={`${styles.btn} ${styles.btnExec}`}
                    disabled={busy || (isDirty && validationErrors.length > 0)}
                    onClick={() => void handleExecuteMacro()}
                  >
                    Esegui macro (Piano)
                  </button>
                )}

                {canEdit && !isNew && selectedId && (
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

            {/* Binario sequenziale a nodi */}
            <section class={styles.trackSection} aria-label="Binario sequenziale nodi">
              <div class={styles.trackHeader}>
                <span class="label-tech">BINARIO SEQUENZIALE ({draft.steps.length} PASSI)</span>
                <span class="label-tech">ESECUZIONE DETERMINISTICA IN SERIE</span>
              </div>

              <div class={styles.railTimeline}>
                {draft.steps.map((step, idx) => {
                  const info = describeMacroStep(step, commands, params);
                  const accent =
                    info.risk === 'neutral'
                      ? 'var(--ink-secondary)'
                      : riskColorVar(info.risk);
                  const isOpen = expandedStep === idx;
                  const numStr = String(idx + 1).padStart(2, '0');

                  return (
                    <div
                      key={idx}
                      class={styles.nodeWrap}
                      style={{ '--node-accent': accent } as Record<string, string>}
                    >
                      <span class={`${styles.nodeIndex} tnum`}>{numStr}</span>

                      <div class={styles.nodeHead}>
                        <div class={styles.nodeMain}>
                          <div class={styles.nodeTagRow}>
                            <span class={styles.nodeTypeTag} style={{ color: accent }}>
                              {info.badge}
                            </span>
                            {info.risk !== 'neutral' && (
                              <span class="label-tech" style={{ color: accent }}>
                                {riskLabel(info.risk)}
                              </span>
                            )}
                          </div>
                          <div class={styles.nodeTitle}>{info.title}</div>
                          <div class={styles.nodeSub}>{info.detail}</div>
                        </div>

                        <div class={styles.nodeControls}>
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                class={styles.iconBtn}
                                disabled={idx === 0}
                                onClick={() => moveStep(idx, -1)}
                                aria-label={`Sposta su nodo ${numStr}`}
                                title="Sposta su"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                class={styles.iconBtn}
                                disabled={idx === draft.steps.length - 1}
                                onClick={() => moveStep(idx, 1)}
                                aria-label={`Sposta giù nodo ${numStr}`}
                                title="Sposta giù"
                              >
                                ↓
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            class={styles.iconBtn}
                            onClick={() => setExpandedStep(isOpen ? null : idx)}
                            aria-expanded={isOpen}
                          >
                            {isOpen ? 'Chiudi' : canEdit ? 'Modifica' : 'Dettagli'}
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              class={styles.iconBtn}
                              disabled={draft.steps.length <= 1}
                              onClick={() => removeStepAt(idx)}
                              aria-label={`Elimina nodo ${numStr}`}
                              title="Elimina nodo"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div class={styles.nodeEditor}>
                          {step.type === 'command' && (
                            <CommandNodeEditor
                              step={step}
                              commands={commands}
                              disabled={!canEdit}
                              onChange={(next) => updateStepAt(idx, next)}
                            />
                          )}
                          {step.type === 'write' && (
                            <WriteNodeEditor
                              step={step}
                              params={params}
                              disabled={!canEdit}
                              onChange={(next) => updateStepAt(idx, next)}
                            />
                          )}
                          {step.type === 'wait' && (
                            <WaitNodeEditor
                              step={step}
                              disabled={!canEdit}
                              onChange={(next) => updateStepAt(idx, next)}
                            />
                          )}
                          {step.type === 'expect' && (
                            <ConditionEditor
                              condition={step.condition}
                              disabled={!canEdit}
                              onChange={(condition: Condition) =>
                                updateStepAt(idx, { type: 'expect', condition })
                              }
                            />
                          )}
                          {step.type === 'notify' && (
                            <NotifyNodeEditor
                              step={step}
                              disabled={!canEdit}
                              onChange={(next) => updateStepAt(idx, next)}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {canEdit && (
                <div class={styles.addPalette}>
                  <span class="label-tech" style={{ alignSelf: 'center', marginRight: '4px' }}>
                    + AGGIUNGI NODO:
                  </span>
                  {(['command', 'wait', 'expect', 'write', 'notify'] as MacroStep['type'][]).map(
                    (type) => (
                      <button
                        key={type}
                        type="button"
                        class={styles.addNodeBtn}
                        disabled={draft.steps.length >= 50}
                        onClick={() => appendStep(type)}
                      >
                        + {type.toUpperCase()}
                      </button>
                    ),
                  )}
                </div>
              )}
            </section>

            {/* Risultati Dry-Run e Cronologia Giri */}
            <div class={styles.resultsGrid}>
              <section class={styles.subPanel} aria-label="Esito prova a secco macro">
                <div class={styles.subHead}>
                  <span class="label-tech">PROVA A SECCO (DRY-RUN)</span>
                  {dryRunResult && (
                    <span
                      class={styles.statusBadge}
                      style={{
                        color: riskColorVar(dryRunResult.class),
                        borderColor: riskColorVar(dryRunResult.class),
                      }}
                    >
                      {riskLabel(dryRunResult.class)}
                    </span>
                  )}
                </div>

                {!dryRunResult ? (
                  <p class={styles.roleNote}>
                    Premi «Prova a secco» per calcolare il piano (prima → dopo), il tempo totale di attesa e valutare ogni nodo EXPECT sulle letture attuali senza inviare nulla al regolatore.
                  </p>
                ) : (
                  <>
                    <div class={styles.drySummary}>
                      <span class="tnum">ATTESA TOTALE: {fmtDuration(dryRunResult.total_wait_s)}</span>
                      <span>·</span>
                      <span class="tnum">PASSI PIANO: {dryRunResult.steps.length}</span>
                      <span>·</span>
                      <span class="tnum">EXPECT: {dryRunResult.expects.length}</span>
                    </div>

                    {dryRunResult.warnings.length > 0 && (
                      <div class={styles.warningBox}>
                        {dryRunResult.warnings.map((w, i) => (
                          <span key={i}>▲ {w}</span>
                        ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <div class="label-tech">PASSI AL REGOLATORE</div>
                      {dryRunResult.steps.map((st, i) => (
                        <div key={i} class={styles.stepPreviewRow}>
                          <span class="mono" style={{ fontSize: '0.76rem', color: 'var(--ink-secondary)' }}>
                            {st.key || `Passo ${i + 1}`}
                          </span>
                          <div class={`${styles.diffLine} tnum`}>
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              {formatStepValueForKey(st.key, st.before, params)}
                            </span>
                            <span>→</span>
                            <span style={{ color: 'var(--ink-primary)', fontWeight: 600 }}>
                              {formatStepValueForKey(st.key, st.after, params)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {dryRunResult.expects.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <div class="label-tech">VALUTAZIONE EXPECT ATTUALE</div>
                        {dryRunResult.expects.map((ex, i) => (
                          <div key={i} class={styles.expectRow}>
                            <span>
                              {ex.condition && typeof ex.condition === 'object' && 'type' in ex.condition
                                ? formatConditionSummary(ex.condition as unknown as Condition)
                                : JSON.stringify(ex.condition)}
                            </span>
                            <span
                              style={{
                                color: ex.holds ? 'var(--energy-float)' : 'var(--risk-danger)',
                                fontWeight: 600,
                              }}
                            >
                              {ex.holds ? 'VERA ✓' : 'FALSA ✕'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </section>

              <section class={styles.subPanel} aria-label="Giri della macro">
                <div class={styles.subHead}>
                  <span class="label-tech">GIRI ESEGUITI ({runs.length})</span>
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
                  <p class={styles.roleNote}>Salva la macro per registrarne ed ispezionarne i giri.</p>
                ) : runs.length === 0 ? (
                  <p class={styles.roleNote}>Nessuna esecuzione registrata per questa macro.</p>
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

/* --- Editor dei 5 tipi di nodo --- */

function CommandNodeEditor({
  step,
  commands,
  disabled,
  onChange,
}: {
  step: Extract<MacroStep, { type: 'command' }>;
  commands: DeviceCommandSchema[];
  disabled?: boolean;
  onChange: (next: MacroStep) => void;
}) {
  const meta = commands.find((c) => c.key === step.key);
  const presets = [60, 300, 900, 1800];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div class={styles.row2}>
        <div class={styles.field}>
          <label class={styles.fieldLabel}>Comando dispositivo (C0)</label>
          <select
            class={styles.select}
            value={step.key}
            disabled={disabled}
            onChange={(e) => {
              const nextKey = (e.target as HTMLSelectElement).value;
              const nextMeta = commands.find((c) => c.key === nextKey);
              onChange({
                type: 'command',
                key: nextKey,
                duration_s: nextMeta?.timed_only ? step.duration_s || 300 : null,
              });
            }}
          >
            {commands.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label.it} ({c.key}) · {riskLabel(c.class)}
              </option>
            ))}
          </select>
        </div>

        {(meta?.timed_only || step.duration_s != null) && (
          <div class={styles.field}>
            <label class={styles.fieldLabel}>Durata a tempo (secondi)</label>
            <input
              type="number"
              min={1}
              step={30}
              class={`${styles.input} tnum`}
              value={step.duration_s ?? 300}
              disabled={disabled}
              onInput={(e) => {
                const v = Math.max(1, Math.round(Number((e.target as HTMLInputElement).value)));
                if (Number.isFinite(v)) onChange({ ...step, duration_s: v });
              }}
            />
          </div>
        )}
      </div>

      {meta?.timed_only && !disabled && (
        <div class={styles.chipGroup}>
          {presets.map((sec) => (
            <button
              key={sec}
              type="button"
              class={`${styles.chipBtn} ${step.duration_s === sec ? styles.chipBtnActive : ''}`}
              onClick={() => onChange({ ...step, duration_s: sec })}
            >
              {fmtDuration(sec)}
            </button>
          ))}
        </div>
      )}

      {meta?.note && <p class={styles.roleNote}>{meta.note}</p>}
      {step.key === 'load_off' && (
        <div class={styles.interlockWarn}>
          Interblocco attivo sul sito: router 4G ed Elfin sono alimentati dall’uscita LOAD. Il backend rifiuterà l’esecuzione di <code>load_off</code>.
        </div>
      )}
    </div>
  );
}

function WriteNodeEditor({
  step,
  params,
  disabled,
  onChange,
}: {
  step: Extract<MacroStep, { type: 'write' }>;
  params: DeviceParamSchema[];
  disabled?: boolean;
  onChange: (next: MacroStep) => void;
}) {
  const param = params.find((p) => p.key === step.key) || params[0];
  const [textVal, setTextVal] = useState<string>(() =>
    param ? formatRawToWriteInput(param, step.value) : String(step.value),
  );

  useEffect(() => {
    if (param) {
      setTextVal(formatRawToWriteInput(param, step.value));
    }
  }, [step.key, step.value, param?.key]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div class={styles.row2}>
        <div class={styles.field}>
          <label class={styles.fieldLabel}>Parametro registro (D0)</label>
          <select
            class={styles.select}
            value={step.key}
            disabled={disabled}
            onChange={(e) => {
              const nextKey = (e.target as HTMLSelectElement).value;
              const nextParam = params.find((p) => p.key === nextKey);
              const nextVal =
                nextParam?.current ??
                nextParam?.effective_min ??
                nextParam?.values[0]?.value ??
                0;
              onChange({ type: 'write', key: nextKey, value: nextVal });
            }}
          >
            {params.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label.it} ({p.key})
              </option>
            ))}
          </select>
        </div>

        <div class={styles.field}>
          <label class={styles.fieldLabel}>
            Nuovo valore {param?.unit ? `(${param.unit})` : ''} · raw {step.value}
          </label>
          {param?.kind === 'enum' && param.values.length > 0 ? (
            <select
              class={styles.select}
              value={step.value}
              disabled={disabled}
              onChange={(e) =>
                onChange({
                  ...step,
                  value: Number((e.target as HTMLSelectElement).value),
                })
              }
            >
              {param.values.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.value} · {opt.label.it}
                </option>
              ))}
            </select>
          ) : param?.kind === 'flags' && param.values.length > 0 ? (
            <div class={styles.chipGroup}>
              {param.values.map((opt) => {
                const on = (step.value & opt.value) !== 0;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={disabled}
                    class={`${styles.chipBtn} ${on ? styles.chipBtnActive : ''}`}
                    onClick={() =>
                      onChange({
                        ...step,
                        value: on ? step.value & ~opt.value : step.value | opt.value,
                      })
                    }
                  >
                    {opt.label.it}
                  </button>
                );
              })}
            </div>
          ) : (
            <input
              type="text"
              class={`${styles.input} tnum`}
              value={textVal}
              disabled={disabled}
              placeholder={param?.kind === 'hhmm' ? 'HH:MM' : undefined}
              onInput={(e) => {
                const rawStr = (e.target as HTMLInputElement).value;
                setTextVal(rawStr);
                if (!param) {
                  const n = Number(rawStr);
                  if (Number.isInteger(n)) onChange({ ...step, value: n });
                  return;
                }
                const parsed = formatWriteInputToRaw(param, rawStr);
                if (parsed !== null) {
                  onChange({ ...step, value: parsed });
                }
              }}
            />
          )}
        </div>
      </div>

      {param && (
        <p class={styles.roleNote}>
          Limiti effettivi:{' '}
          <span class="tnum">
            {fmtParamValue(param.effective_min, param.kind, param.unit, param.values)} –{' '}
            {fmtParamValue(param.effective_max, param.kind, param.unit, param.values)}
          </span>
          {param.current != null && (
            <>
              {' '}
              · Attuale:{' '}
              <span class="tnum">
                {fmtParamValue(param.current, param.kind, param.unit, param.values)}
              </span>
            </>
          )}
          {param.note ? ` · ${param.note}` : ''}
        </p>
      )}
    </div>
  );
}

function WaitNodeEditor({
  step,
  disabled,
  onChange,
}: {
  step: Extract<MacroStep, { type: 'wait' }>;
  disabled?: boolean;
  onChange: (next: MacroStep) => void;
}) {
  const presets = [5, 15, 30, 60, 180, 300];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div class={styles.field}>
        <label class={styles.fieldLabel}>Durata attesa (1 – 600 secondi)</label>
        <input
          type="number"
          min={1}
          max={600}
          class={`${styles.input} tnum`}
          value={step.seconds}
          disabled={disabled}
          onInput={(e) => {
            const v = Math.max(1, Math.min(600, Math.round(Number((e.target as HTMLInputElement).value))));
            if (Number.isFinite(v)) onChange({ type: 'wait', seconds: v });
          }}
        />
      </div>
      {!disabled && (
        <div class={styles.chipGroup}>
          {presets.map((s) => (
            <button
              key={s}
              type="button"
              class={`${styles.chipBtn} ${step.seconds === s ? styles.chipBtnActive : ''}`}
              onClick={() => onChange({ type: 'wait', seconds: s })}
            >
              {fmtDuration(s)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function NotifyNodeEditor({
  step,
  disabled,
  onChange,
}: {
  step: Extract<MacroStep, { type: 'notify' }>;
  disabled?: boolean;
  onChange: (next: MacroStep) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div class={styles.row2}>
        <div class={styles.field}>
          <label class={styles.fieldLabel}>Priorità</label>
          <select
            class={styles.select}
            value={step.priority || 'default'}
            disabled={disabled}
            onChange={(e) =>
              onChange({
                ...step,
                priority: (e.target as HTMLSelectElement).value as Priority,
              })
            }
          >
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div class={styles.field}>
          <label class={styles.fieldLabel}>Titolo notifica (obbligatorio)</label>
          <input
            type="text"
            class={styles.input}
            value={step.title}
            disabled={disabled}
            onInput={(e) =>
              onChange({ ...step, title: (e.target as HTMLInputElement).value })
            }
          />
        </div>
      </div>
      <div class={styles.field}>
        <label class={styles.fieldLabel}>Corpo messaggio (opzionale)</label>
        <textarea
          class={styles.textarea}
          value={step.body ?? ''}
          disabled={disabled}
          onInput={(e) =>
            onChange({ ...step, body: (e.target as HTMLTextAreaElement).value })
          }
        />
      </div>
    </div>
  );
}
