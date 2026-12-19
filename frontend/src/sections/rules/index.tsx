import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import {
  ApiError,
  deleteRule,
  disableRule,
  enableRule,
  getAutomation,
  getDeviceSchema,
  getMacros,
  getRules,
} from '@/core/api/client';
import type { DeviceSchemaResponse } from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { fmtAge, fmtDuration } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { browserOffline } from '@/core/pwa/store';
import {
  appState,
  automationState,
  fromOfflineCache,
  isStale,
  sampleAgeS,
  subscribeRuleEvents,
} from '@/core/state/store';
import { AutomationConsole } from './AutomationConsole';
import { RuleEditorDrawer } from './RuleEditorDrawer';
import { RuleLabPanel } from './RuleLabPanel';
import {
  createDefaultRuleDraft,
  DEFAULT_RULE_IDS,
  isRuleNotifyOnly,
  summarizeRuleOneLine,
  type Rule,
  type RuleItem,
} from './ruleMeta';
import { RuleNodeGraph } from './RuleNodeGraph';
import styles from './RulesSection.module.css';

type FilterMode = 'all' | 'enabled' | 'disabled' | 'error';

interface EditorState {
  mode: 'create' | 'edit';
  rule: Rule;
  enabled: boolean;
}

function StaleNoticeBanner() {
  const stale = isStale.value;
  const age = sampleAgeS.value;
  const offline = fromOfflineCache.value || browserOffline.value;
  if (!stale && !offline) return null;
  return (
    <div class={`${styles.noticeStrip} ${styles.noticeStale}`}>
      <span>
        <strong>{offline ? 'Modalità offline' : 'Telemetria non fresca (stale)'}:</strong>{' '}
        {age != null ? `ultimo campione ${fmtAge(age)}` : 'nessun campione recente'}. I valori live nei nodi e il dry-run non riflettono misure correnti.
      </span>
    </div>
  );
}

export default function RulesSection() {
  const scenario = getMockScenario();
  const isMockEmpty = scenario === 'empty';
  const isMockLoading = scenario === 'loading';
  const isMockError = scenario === 'error';

  const role = currentRole.value;
  const admin = isAdmin.value;
  const operator = isOperator.value;
  const offline = fromOfflineCache.value || browserOffline.value;

  const [items, setItems] = useState<RuleItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const [deviceSchema, setDeviceSchema] = useState<DeviceSchemaResponse | null>(null);
  const [macroIds, setMacroIds] = useState<string[]>([]);

  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState<string>('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);

  const refreshAutomation = useCallback(async () => {
    if (isMockEmpty) {
      automationState.value = { paused: false, paused_until: null };
      return;
    }
    if (isMockLoading || isMockError) return;
    try {
      const auto = await getAutomation();
      automationState.value = auto;
    } catch {
      // Gestito dallo stato globale / retry manuale
    }
  }, [isMockEmpty, isMockLoading, isMockError]);

  const loadRulesData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (isMockEmpty) {
        automationState.value = { paused: false, paused_until: null };
        setItems([]);
        setErrorMsg(null);
        setLoading(false);
        return;
      }
      if (isMockLoading) {
        setLoading(true);
        setErrorMsg(null);
        return;
      }
      if (isMockError) {
        setLoading(false);
        setErrorMsg('Servizio regole non raggiungibile (503).');
        return;
      }

      if (!opts?.silent) setLoading(true);
      setErrorMsg(null);

      try {
        const [rulesRes, autoRes] = await Promise.all([
          getRules(),
          getAutomation().catch(() => automationState.value),
        ]);
        const list = rulesRes.items ?? [];
        setItems(list);
        if (autoRes) automationState.value = autoRes;
        setExpandedId((prev) => {
          if (prev && list.some((x) => x.id === prev)) return prev;
          return list.length > 0 ? list[0]!.id : null;
        });
      } catch (err) {
        setErrorMsg(err instanceof ApiError ? err.detail : 'Errore caricamento regole automazione.');
      } finally {
        setLoading(false);
      }
    },
    [isMockEmpty, isMockLoading, isMockError],
  );

  useEffect(() => {
    void loadRulesData();
  }, [loadRulesData]);

  // Carica opzionalmente schema dispositivo una sola volta senza sottoscrivere l'intera lista a ogni sample SSE
  useEffect(() => {
    if (isMockEmpty || isMockLoading || isMockError || deviceSchema) return;
    if (appState.peek()?.settings) {
      getDeviceSchema()
        .then((s) => setDeviceSchema(s))
        .catch(() => {
          // Fallback statico in ruleMeta.ts sempre disponibile
        });
    }
  }, [deviceSchema, isMockEmpty, isMockLoading, isMockError]);

  useEffect(() => {
    if (isMockEmpty || isMockLoading || isMockError) return;
    return subscribeRuleEvents(() => {
      void loadRulesData({ silent: true });
    });
  }, [loadRulesData, isMockEmpty, isMockLoading, isMockError]);

  const ensureEditorDeps = () => {
    if (!deviceSchema && appState.value?.settings && !isMockEmpty && !isMockLoading && !isMockError) {
      getDeviceSchema().then(setDeviceSchema).catch(() => {});
    }
    if (macroIds.length === 0 && !isMockEmpty && !isMockLoading && !isMockError) {
      getMacros()
        .then((res) => setMacroIds((res.items ?? []).map((m) => m.id)))
        .catch(() => {});
    }
  };

  const counts = useMemo(() => {
    let enabled = 0;
    let disabled = 0;
    let errored = 0;
    for (const item of items) {
      if (item.error || !item.rule) errored += 1;
      if (item.enabled) enabled += 1;
      else disabled += 1;
    }
    return { all: items.length, enabled, disabled, errored };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'enabled' && !item.enabled) return false;
      if (filter === 'disabled' && item.enabled) return false;
      if (filter === 'error' && !item.error && item.rule) return false;
      if (!q) return true;
      const name = item.rule?.name?.toLowerCase() ?? '';
      return item.id.toLowerCase().includes(q) || name.includes(q);
    });
  }, [items, filter, query]);

  const handleToggleRule = async (item: RuleItem) => {
    if (!admin || toggleBusyId || offline) return;
    setToggleBusyId(item.id);
    setActionErr(null);
    try {
      const updated = item.enabled ? await disableRule(item.id) : await enableRule(item.id);
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
    } catch (err) {
      setActionErr(err instanceof ApiError ? err.detail : `Impossibile aggiornare la regola "${item.id}".`);
    } finally {
      setToggleBusyId(null);
    }
  };

  const handleDeleteRule = async (item: RuleItem) => {
    if (!operator || deleteBusyId || offline) return;
    setDeleteBusyId(item.id);
    setActionErr(null);
    try {
      await deleteRule(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setConfirmDeleteId(null);
      if (expandedId === item.id) setExpandedId(null);
    } catch (err) {
      setActionErr(err instanceof ApiError ? err.detail : `Eliminazione di "${item.id}" non riuscita.`);
    } finally {
      setDeleteBusyId(null);
    }
  };

  const openCreateEditor = (seed?: Rule) => {
    if (!operator) return;
    ensureEditorDeps();
    const draft = seed ? JSON.parse(JSON.stringify(seed)) as Rule : createDefaultRuleDraft();
    if (seed) {
      draft.id = `${seed.id}-copia`.slice(0, 64);
      draft.name = seed.name ? `${seed.name} (copia)` : draft.id;
      if (!admin) {
        draft.actions = [{ type: 'notify', priority: 'default', title: draft.name || 'Notifica', body: '' }];
        draft.permissions = { may_command: false, may_write: false, may_touch_load: false };
      }
    }
    setEditor({ mode: 'create', rule: draft, enabled: false });
  };

  const openEditEditor = (item: RuleItem) => {
    if (!item.rule || !operator) return;
    ensureEditorDeps();
    setEditor({
      mode: 'edit',
      rule: item.rule,
      enabled: item.enabled,
    });
  };

  const handleSaved = (saved: RuleItem) => {
    setItems((prev) => {
      const exists = prev.some((x) => x.id === saved.id);
      const next = exists ? prev.map((x) => (x.id === saved.id ? saved : x)) : [...prev, saved];
      return next.sort((a, b) => a.id.localeCompare(b.id));
    });
    setExpandedId(saved.id);
    setEditor(null);
    setActionErr(null);
  };

  return (
    <section class={styles.section}>
      <header class={styles.header}>
        <div>
          <div class="label-tech">AUTOMAZIONI · REGOLE LOGICO-REATTIVE</div>
          <h1 class={styles.title}>Regole automatiche</h1>
        </div>

        <div class={styles.headerActions}>
          <button
            type="button"
            class={styles.btnSecondary}
            disabled={loading || isMockLoading}
            onClick={() => void loadRulesData()}
          >
            {loading ? 'Lettura…' : 'Aggiorna'}
          </button>
          <button
            type="button"
            class={styles.btnPrimary}
            disabled={!operator || offline || isMockLoading}
            onClick={() => openCreateEditor()}
            title={!operator ? 'Richiede ruolo Operatore o Admin' : 'Crea una nuova regola'}
          >
            + Nuova regola
          </button>
        </div>
      </header>

      {/* Console pausa globale sempre in cima */}
      <AutomationConsole
        disabled={offline || isMockLoading || isMockError}
        onRefreshAutomation={refreshAutomation}
      />

      {/* Avviso stale / offline isolato */}
      <StaleNoticeBanner />

      {/* Spiegazione ruoli */}
      <div class={styles.noticeStrip}>
        <span>
          <span class={styles.rolePill}>{role ?? 'nessun ruolo'}</span>{' '}
          {admin
            ? 'Accesso completo: puoi attivare regole, modificare azioni su comandi/scritture e assegnare permessi.'
            : operator
              ? 'Puoi mettere in pausa le automazioni e creare/modificare solo regole spente di sola notifica.'
              : 'Sola lettura: puoi ispezionare i diagrammi logici ed eseguire prove a secco e replay sullo storico.'}
        </span>
      </div>

      {actionErr && (
        <div class={styles.inlineError} role="alert">
          <span>{actionErr}</span>
          <button type="button" class={styles.miniBtn} onClick={() => setActionErr(null)}>
            Chiudi
          </button>
        </div>
      )}

      {/* Toolbar filtri & ricerca */}
      {!loading && !errorMsg && items.length > 0 && (
        <div class={styles.toolbar}>
          <div class={styles.filterRow} role="group" aria-label="Filtra regole">
            <button
              type="button"
              class={`${styles.filterBtn} ${filter === 'all' ? styles.filterBtnActive : ''}`}
              onClick={() => setFilter('all')}
            >
              <span>Tutte</span>
              <span class={`${styles.filterCount} tnum`}>{counts.all}</span>
            </button>
            <button
              type="button"
              class={`${styles.filterBtn} ${filter === 'enabled' ? styles.filterBtnActive : ''}`}
              onClick={() => setFilter('enabled')}
            >
              <span>Attive</span>
              <span class={`${styles.filterCount} tnum`}>{counts.enabled}</span>
            </button>
            <button
              type="button"
              class={`${styles.filterBtn} ${filter === 'disabled' ? styles.filterBtnActive : ''}`}
              onClick={() => setFilter('disabled')}
            >
              <span>Spente</span>
              <span class={`${styles.filterCount} tnum`}>{counts.disabled}</span>
            </button>
            <button
              type="button"
              class={`${styles.filterBtn} ${filter === 'error' ? styles.filterBtnActive : ''} ${counts.errored > 0 ? styles.filterBtnDanger : ''}`}
              onClick={() => setFilter('error')}
            >
              <span>Con errore</span>
              <span class={`${styles.filterCount} tnum`}>{counts.errored}</span>
            </button>
          </div>

          <div class={styles.searchWrap}>
            <input
              type="search"
              class={styles.searchInput}
              placeholder="Cerca per nome o id…"
              aria-label="Cerca regola per nome o id"
              value={query}
              onInput={(ev) => setQuery((ev.target as HTMLInputElement).value)}
            />
            {query && (
              <button
                type="button"
                class={styles.searchClear}
                aria-label="Pulisci ricerca"
                onClick={() => setQuery('')}
              >
                ✕
              </button>
            )}
          </div>
        </div>
      )}

      {/* Stati caricamento / errore / vuoto */}
      {loading && (
        <div class={styles.skeletonList} aria-label="Caricamento regole">
          <div class={styles.skeletonRow} />
          <div class={styles.skeletonRow} />
          <div class={styles.skeletonRow} />
        </div>
      )}

      {!loading && errorMsg && (
        <div class={styles.statePanel} role="alert">
          <span class="label-tech">ERRORE DI RETE</span>
          <h2 class={styles.stateTitle}>Impossibile caricare le regole</h2>
          <p class={styles.stateDesc}>{errorMsg}</p>
          <button type="button" class={styles.btnPrimary} onClick={() => void loadRulesData()}>
            Riprova
          </button>
        </div>
      )}

      {!loading && !errorMsg && items.length === 0 && (
        <div class={styles.statePanel}>
          <span class="label-tech">ARCHIVIO VUOTO</span>
          <h2 class={styles.stateTitle}>Nessuna regola configurata</h2>
          <p class={styles.stateDesc}>
            Non ci sono regole salvate sul server. Puoi creare una nuova regola reattiva con trigger su soglia, bit, fase, assenza dati, cron o evento.
          </p>
          {operator && (
            <button type="button" class={styles.btnPrimary} onClick={() => openCreateEditor()}>
              + Crea prima regola
            </button>
          )}
        </div>
      )}

      {!loading && !errorMsg && items.length > 0 && filteredItems.length === 0 && (
        <div class={styles.statePanel}>
          <span class="label-tech">NESSUNA CORRISPONDENZA</span>
          <h2 class={styles.stateTitle}>Nessuna regola corrisponde al filtro</h2>
          <p class={styles.stateDesc}>Prova a rimuovere la ricerca o cambiare filtro di stato.</p>
          <button
            type="button"
            class={styles.btnSecondary}
            onClick={() => {
              setFilter('all');
              setQuery('');
            }}
          >
            Mostra tutte ({counts.all})
          </button>
        </div>
      )}

      {/* Elenco regole con diagramma espandibile */}
      {!loading && !errorMsg && filteredItems.length > 0 && (
        <div class={styles.rulesList}>
          {filteredItems.map((item) => {
            const expanded = expandedId === item.id;
            const hasErr = Boolean(item.error) || !item.rule;
            const rule = item.rule;
            const perms = rule?.permissions;
            const notifyOnly = isRuleNotifyOnly(rule);
            const canEditOrDelete = operator && (admin || notifyOnly);
            const isDefault = DEFAULT_RULE_IDS.has(item.id);
            const isConfirmingDel = confirmDeleteId === item.id;

            return (
              <article
                key={item.id}
                class={`${styles.ruleRow} ${
                  hasErr
                    ? styles.ruleRowError
                    : item.enabled
                      ? styles.ruleRowEnabled
                      : styles.ruleRowDisabled
                }`}
              >
                <div class={styles.ruleHead}>
                  <button
                    type="button"
                    class={styles.ruleHeadBtn}
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                  >
                    <div class={styles.ruleTitleLine}>
                      <span class={styles.ruleName}>{rule?.name || item.id}</span>
                      <span class={styles.ruleId}>{item.id}</span>
                      {isDefault && <span class={styles.tag}>PREDEFINITA</span>}
                      {hasErr && <span class={`${styles.tag} ${styles.tagError}`}>ERRORE JSON</span>}
                    </div>

                    <div class={styles.ruleSummary}>
                      {rule
                        ? summarizeRuleOneLine(rule, deviceSchema)
                        : item.error || 'Definizione della regola non leggibile.'}
                    </div>

                    {rule && (
                      <div class={styles.ruleMetaLine}>
                        <span class={`${styles.tag} tnum`}>
                          Cooldown:{' '}
                          {rule.cooldown_s && rule.cooldown_s > 0
                            ? fmtDuration(rule.cooldown_s)
                            : '0 s'}
                        </span>
                        {notifyOnly ? (
                          <span class={styles.tag}>SOLA NOTIFICA</span>
                        ) : (
                          <>
                            {perms?.may_command && (
                              <span class={`${styles.tag} ${styles.tagPerm}`}>may_command</span>
                            )}
                            {perms?.may_write && (
                              <span class={`${styles.tag} ${styles.tagPerm}`}>may_write</span>
                            )}
                            {perms?.may_touch_load && (
                              <span class={`${styles.tag} ${styles.tagPermLoad}`}>
                                may_touch_load
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </button>

                  <div class={styles.headControls}>
                    <button
                      type="button"
                      class={`${styles.switchBtn} ${item.enabled ? styles.switchBtnOn : ''}`}
                      disabled={!admin || toggleBusyId === item.id || offline}
                      aria-pressed={item.enabled}
                      aria-label={item.enabled ? `Disabilita ${item.id}` : `Abilita ${item.id}`}
                      title={
                        !admin
                          ? 'Solo un Admin può abilitare o disabilitare una regola'
                          : item.enabled
                            ? 'Disabilita regola'
                            : 'Abilita regola'
                      }
                      onClick={() => void handleToggleRule(item)}
                    >
                      <span class={styles.switchDot} />
                      <span>
                        {toggleBusyId === item.id ? '…' : item.enabled ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    <button
                      type="button"
                      class={`${styles.expandChevron} ${expanded ? styles.expandChevronOpen : ''}`}
                      aria-label={expanded ? `Comprimi ${item.id}` : `Espandi ${item.id}`}
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                    >
                      ▸
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div class={styles.ruleBody}>
                    <div class={styles.bodyActionBar}>
                      <span class="label-tech">
                        {rule ? 'DIAGRAMMA LOGICO & BANCO PROVE' : 'ISPEZIONE REGOLA CORROTTA'}
                      </span>

                      <div class={styles.bodyActionGroup}>
                        {rule && (
                          <>
                            <button
                              type="button"
                              class={styles.miniBtn}
                              disabled={!canEditOrDelete || offline}
                              title={
                                !operator
                                  ? 'Sola lettura'
                                  : !canEditOrDelete
                                    ? 'Solo Admin può modificare regole con comandi, scritture o permessi'
                                    : 'Modifica regola'
                              }
                              onClick={() => openEditEditor(item)}
                            >
                              Modifica
                            </button>
                            <button
                              type="button"
                              class={styles.miniBtn}
                              disabled={!operator || offline}
                              onClick={() => openCreateEditor(rule)}
                            >
                              Duplica
                            </button>
                          </>
                        )}

                        {!isConfirmingDel ? (
                          <button
                            type="button"
                            class={`${styles.miniBtn} ${styles.miniBtnDanger}`}
                            disabled={!canEditOrDelete || offline}
                            title={
                              !canEditOrDelete
                                ? 'Solo Admin può eliminare questa regola'
                                : 'Elimina regola'
                            }
                            onClick={() => setConfirmDeleteId(item.id)}
                          >
                            Elimina
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              class={`${styles.miniBtn} ${styles.miniBtnConfirm}`}
                              disabled={deleteBusyId === item.id}
                              onClick={() => void handleDeleteRule(item)}
                            >
                              {deleteBusyId === item.id ? 'Eliminazione…' : 'Conferma elimina'}
                            </button>
                            <button
                              type="button"
                              class={styles.miniBtn}
                              disabled={deleteBusyId === item.id}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Annulla
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {hasErr && (
                      <div class={styles.corruptBox} role="alert">
                        <strong>Regola salvata corrotta o illeggibile dal server</strong>
                        <span>Dettaglio: {item.error || 'JSON nullo o formato non valido.'}</span>
                      </div>
                    )}

                    {rule && (
                      <div class={styles.bodyColumns}>
                        <RuleNodeGraph rule={rule} schema={deviceSchema} />
                        <RuleLabPanel
                          ruleId={item.id}
                          rule={rule}
                          offlineDisabled={offline}
                        />
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {editor && (
        <RuleEditorDrawer
          mode={editor.mode}
          initialRule={editor.rule}
          initialEnabled={editor.enabled}
          schema={deviceSchema}
          macroIds={macroIds}
          onClose={() => setEditor(null)}
          onSaved={handleSaved}
        />
      )}
    </section>
  );
}
