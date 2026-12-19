import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  ApiError,
  deleteProfile,
  getDeviceSchema,
  getProfiles,
  refreshSettings,
} from '@/core/api/client';
import type { DeviceSchemaResponse, Schemas } from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { fmtAge, riskColorVar, riskLabel } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { openPlanFromProfile } from '@/core/plan/engine';
import { appState, fromOfflineCache, isStale, refreshState } from '@/core/state/store';
import { DeltaMatrix } from './DeltaMatrix';
import { ProfileEditor } from './ProfileEditor';
import { ProfileStrip } from './ProfileStrip';
import {
  BASELINE_ID,
  formatProfileTimestamp,
  maxRiskClass,
  normalizeRiskClass,
  sortProfiles,
} from './profileMeta';
import styles from './ProfilesSection.module.css';

type LoadStatus = 'loading' | 'ready' | 'empty' | 'error';

interface EditorState {
  mode: 'create' | 'edit';
  sourceKind: 'b2' | 'duplicate' | 'edit';
  sourceProfile: Schemas['Profile'] | null;
}

const PROFILES_CACHE_KEY = 'mppt_profiles_cache_v1';

function loadCachedProfiles(): Schemas['Profile'][] | null {
  try {
    const raw = window.localStorage.getItem(PROFILES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { items?: Schemas['Profile'][] };
    return Array.isArray(parsed?.items) ? parsed.items : null;
  } catch {
    return null;
  }
}

function saveCachedProfiles(items: Schemas['Profile'][]): void {
  try {
    window.localStorage.setItem(
      PROFILES_CACHE_KEY,
      JSON.stringify({ savedAt: Math.floor(Date.now() / 1000), items }),
    );
  } catch {
    // Ignora errori quota
  }
}

export default function ProfilesSection() {
  const scenario = getMockScenario();
  const canEdit = isOperator.value;
  const canApply = isAdmin.value;
  const roleLabel = currentRole.value || 'nessuno';

  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [profiles, setProfiles] = useState<Schemas['Profile'][]>([]);
  const [selectedId, setSelectedId] = useState<string>(BASELINE_ID);

  const [schema, setSchema] = useState<DeviceSchemaResponse | null>(null);
  const [schemaFallback, setSchemaFallback] = useState<boolean>(false);
  const [schemaErrorDetail, setSchemaErrorDetail] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<{ title: string; detail: string } | null>(null);
  const [profilesOfflineCache, setProfilesOfflineCache] = useState<boolean>(false);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [refreshB2Busy, setRefreshB2Busy] = useState<boolean>(false);

  const loadData = useCallback(async (opts?: { silent?: boolean; selectId?: string }) => {
    const activeScenario = getMockScenario();
    if (activeScenario === 'loading') {
      setLoadStatus('loading');
      return;
    }
    if (activeScenario === 'empty') {
      setProfiles([]);
      setSchema(null);
      setSchemaFallback(false);
      setLoadError(null);
      setProfilesOfflineCache(false);
      setLoadStatus('empty');
      return;
    }
    if (activeScenario === 'error') {
      setLoadError({
        title: 'Servizio non raggiungibile (503)',
        detail: 'Impossibile caricare il catalogo profili dal backend del cancello.',
      });
      setLoadStatus('error');
      return;
    }

    if (!opts?.silent) {
      setLoadStatus('loading');
    }
    setLoadError(null);

    const [profRes, schemaRes] = await Promise.allSettled([getProfiles(), getDeviceSchema()]);

    if (profRes.status === 'rejected') {
      const err = profRes.reason;
      const isOffline =
        fromOfflineCache.value || (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (isOffline) {
        const cached = loadCachedProfiles();
        if (cached && cached.length > 0) {
          const sorted = sortProfiles(cached);
          setProfiles(sorted);
          setProfilesOfflineCache(true);
          setSchema(null);
          setSchemaFallback(true);
          setSchemaErrorDetail('Cache offline attiva: schema B2 non verificabile.');
          setSelectedId((prev) =>
            opts?.selectId && sorted.some((p) => p.id === opts.selectId)
              ? opts.selectId
              : sorted.some((p) => p.id === prev)
                ? prev
                : sorted[0].id,
          );
          setLoadStatus('ready');
          return;
        }
      }

      if (err instanceof ApiError) {
        setLoadError({ title: `${err.title} (${err.status})`, detail: err.detail });
      } else {
        setLoadError({
          title: 'Errore caricamento profili',
          detail: err instanceof Error ? err.message : 'Richiesta non riuscita',
        });
      }
      setLoadStatus('error');
      return;
    }

    const sorted = sortProfiles(profRes.value.items || []);
    saveCachedProfiles(sorted);
    setProfiles(sorted);
    setProfilesOfflineCache(false);

    if (schemaRes.status === 'fulfilled') {
      setSchema(schemaRes.value);
      setSchemaFallback(false);
      setSchemaErrorDetail(null);
    } else {
      const sErr = schemaRes.reason;
      setSchema(null);
      setSchemaFallback(true);
      if (sErr instanceof ApiError) {
        setSchemaErrorDetail(
          `Schema dispositivo non disponibile (${sErr.status}): ${sErr.detail}. Visualizzazione con valori grezzi del profilo.`,
        );
      } else {
        setSchemaErrorDetail(
          'Schema dispositivo non disponibile: visualizzazione con valori grezzi del profilo.',
        );
      }
    }

    if (sorted.length === 0) {
      setLoadStatus('empty');
      return;
    }

    setSelectedId((prev) => {
      if (opts?.selectId && sorted.some((p) => p.id === opts.selectId)) {
        return opts.selectId;
      }
      if (sorted.some((p) => p.id === prev)) {
        return prev;
      }
      return sorted[0].id;
    });
    setLoadStatus('ready');
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Ricarica silenziosa quando lo stream SSE aggiorna le impostazioni B2
  const stateSettingsRef = appState.value?.settings;
  const lastSettingsRef = useRef(stateSettingsRef);
  useEffect(() => {
    if (stateSettingsRef && stateSettingsRef !== lastSettingsRef.current) {
      lastSettingsRef.current = stateSettingsRef;
      if (scenario !== 'empty' && scenario !== 'error' && scenario !== 'loading') {
        void loadData({ silent: true });
      }
    }
  }, [stateSettingsRef, scenario, loadData]);

  const handleRefreshB2 = async () => {
    if (!canEdit || refreshB2Busy) return;
    setRefreshB2Busy(true);
    setActionNotice(null);
    try {
      await refreshSettings();
      await refreshState();
      await loadData({ silent: true });
      setActionNotice({
        kind: 'ok',
        text: 'Rilettura B2 accodata verso il regolatore. La matrice si aggiornerà appena arriva la risposta.',
      });
    } catch (err) {
      setActionNotice({
        kind: 'err',
        text: err instanceof ApiError ? err.detail : 'Impossibile richiedere la rilettura B2',
      });
    } finally {
      setRefreshB2Busy(false);
    }
  };

  const handleConfirmDelete = async (profile: Schemas['Profile']) => {
    if (profile.builtin || !canEdit || deleteBusy) return;
    setDeleteBusy(true);
    setActionNotice(null);
    try {
      await deleteProfile(profile.id);
      setDeleteConfirmId(null);
      setActionNotice({
        kind: 'ok',
        text: `Profilo «${profile.name}» (${profile.id}) eliminato.`,
      });
      await loadData({ silent: true, selectId: BASELINE_ID });
    } catch (err) {
      setActionNotice({
        kind: 'err',
        text: err instanceof ApiError ? `${err.title}: ${err.detail}` : 'Eliminazione non riuscita',
      });
    } finally {
      setDeleteBusy(false);
    }
  };

  const selectedProfile = profiles.find((p) => p.id === selectedId) || profiles[0] || null;
  const baselineProfile =
    profiles.find((p) => p.builtin || p.id === BASELINE_ID) || null;

  const settingsAgeS = appState.value?.settings?.age_s ?? null;
  const settingsTooOld = typeof settingsAgeS === 'number' && settingsAgeS > 900;
  const offlineReadOnly = profilesOfflineCache || fromOfflineCache.value;
  const staleSignal = isStale.value || settingsTooOld || offlineReadOnly;

  const hasB2Params = Boolean(schema?.params?.some((p) => typeof p.current === 'number'));

  return (
    <section class={styles.section}>
      {/* Intestazione */}
      <header class={styles.header}>
        <div class={styles.headerTitleBlock}>
          <div class="label-tech">CONFIGURAZIONI SALVATE · MATRICE DELTA</div>
          <h1 class={styles.title}>Profili del regolatore</h1>
          <p class={styles.subtitle}>
            Confronto vettoriale <span class="mono">attuale → profilo</span> ancorato alla pietra
            miliare <span class="mono">baseline</span>.
          </p>
        </div>

        <div class={styles.headerActions}>
          {loadStatus === 'ready' && !editor && (
            <>
              <button
                type="button"
                class={styles.secondaryBtn}
                disabled={!canEdit || offlineReadOnly || !hasB2Params}
                title={
                  !canEdit
                    ? 'Richiede ruolo operator o admin'
                    : offlineReadOnly
                      ? 'Non disponibile offline'
                      : !hasB2Params
                        ? 'Impostazioni B2 non disponibili'
                        : 'Crea un profilo catturando tutte le impostazioni attuali B2'
                }
                onClick={() => {
                  setDeleteConfirmId(null);
                  setActionNotice(null);
                  setEditor({
                    mode: 'create',
                    sourceKind: 'b2',
                    sourceProfile: null,
                  });
                }}
              >
                Cattura B2
              </button>

              <button
                type="button"
                class={styles.primaryBtn}
                disabled={!canEdit || offlineReadOnly}
                title={
                  !canEdit
                    ? 'Richiede ruolo operator o admin'
                    : offlineReadOnly
                      ? 'Non disponibile offline'
                      : 'Crea un nuovo profilo di configurazione'
                }
                onClick={() => {
                  setDeleteConfirmId(null);
                  setActionNotice(null);
                  setEditor({
                    mode: 'create',
                    sourceKind: hasB2Params ? 'b2' : 'duplicate',
                    sourceProfile: selectedProfile,
                  });
                }}
              >
                + Nuovo profilo
              </button>
            </>
          )}

          <button
            type="button"
            class={styles.secondaryBtn}
            onClick={() => void loadData()}
            disabled={loadStatus === 'loading'}
          >
            Aggiorna
          </button>
        </div>
      </header>

      {/* Avvisi ruolo */}
      {!canEdit ? (
        <div class={styles.noticeStrip}>
          <span>
            <strong>Sola lettura (ruolo: {roleLabel}):</strong> puoi ispezionare i profili e la
            matrice delta. Creare/modificare profili richiede <code>operator</code>; applicarli al
            regolatore richiede <code>admin</code>.
          </span>
        </div>
      ) : !canApply ? (
        <div class={styles.noticeStrip}>
          <span>
            <strong>Ruolo {roleLabel}:</strong> puoi creare, duplicare, modificare ed eliminare
            profili. Applicare un profilo al regolatore richiede il ruolo <code>admin</code>.
          </span>
        </div>
      ) : null}

      {/* Avviso stale / offline / B2 vecchie */}
      {staleSignal && loadStatus !== 'loading' && loadStatus !== 'error' && (
        <div class={styles.noticeCautionStrip}>
          <span>
            {offlineReadOnly
              ? 'Modalità cache offline: dati di sola lettura salvati localmente. Le modifiche ai profili sono disabilitate.'
              : settingsTooOld
                ? `Impostazioni B2 lette ${fmtAge(settingsAgeS)}: superati 15 min — la guardia di sicurezza richiede una rilettura B2 prima di applicare un profilo.`
                : 'Telemetria o collegamento marcati non freschi: verifica l’età della lettura B2 prima di applicare modifiche.'}
          </span>
          {canEdit && !offlineReadOnly && (
            <button
              type="button"
              class={styles.secondaryBtn}
              disabled={refreshB2Busy}
              onClick={() => void handleRefreshB2()}
            >
              {refreshB2Busy ? 'Invio…' : 'Rileggi B2'}
            </button>
          )}
        </div>
      )}

      {/* Fallback 503 schema */}
      {schemaFallback && schemaErrorDetail && loadStatus === 'ready' && (
        <div class={styles.noticeCautionStrip}>
          <span>{schemaErrorDetail}</span>
          {canEdit && !offlineReadOnly && (
            <button
              type="button"
              class={styles.secondaryBtn}
              disabled={refreshB2Busy}
              onClick={() => void handleRefreshB2()}
            >
              {refreshB2Busy ? 'Invio…' : 'Rileggi impostazioni B2'}
            </button>
          )}
        </div>
      )}

      {/* Feedback azioni */}
      {actionNotice && (
        <div class={actionNotice.kind === 'err' ? styles.noticeErrorStrip : styles.noticeStrip}>
          <span>{actionNotice.text}</span>
          <button
            type="button"
            class={styles.miniActionBtn}
            onClick={() => setActionNotice(null)}
          >
            Chiudi
          </button>
        </div>
      )}

      {/* Stato LOADING */}
      {loadStatus === 'loading' && (
        <>
          <div class="label-tech">CARICAMENTO CATALOGO PROFILI E SCHEMA B2…</div>
          <div class={styles.skeletonStrip} aria-busy="true">
            <div class={styles.skeletonCard} />
            <div class={styles.skeletonCard} />
            <div class={styles.skeletonCard} />
          </div>
          <div class={styles.skeletonMatrix} aria-busy="true">
            <div class={styles.skeletonRow} />
            <div class={styles.skeletonRow} />
            <div class={styles.skeletonRow} />
            <div class={styles.skeletonRow} />
          </div>
        </>
      )}

      {/* Stato ERROR */}
      {loadStatus === 'error' && loadError && (
        <div class={styles.statePanel} role="alert">
          <div class="label-tech">ERRORE DI CARICAMENTO</div>
          <h2 class={styles.stateTitle}>{loadError.title}</h2>
          <p class={styles.stateBody}>{loadError.detail}</p>
          <button type="button" class={styles.primaryBtn} onClick={() => void loadData()}>
            Riprova
          </button>
        </div>
      )}

      {/* Stato EMPTY */}
      {loadStatus === 'empty' && (
        <div class={styles.statePanel}>
          <div class="label-tech">CATALOGO VUOTO</div>
          <h2 class={styles.stateTitle}>Nessun profilo disponibile</h2>
          <p class={styles.stateBody}>
            Non risultano profili caricati né impostazioni B2 pronte sul sito. Quando il servizio è
            raggiungibile puoi catturare lo stato B2 attuale o creare un nuovo profilo di riferimento.
          </p>
          {canEdit && !offlineReadOnly && scenario !== 'empty' && (
            <button
              type="button"
              class={styles.primaryBtn}
              onClick={() =>
                setEditor({
                  mode: 'create',
                  sourceKind: hasB2Params ? 'b2' : 'duplicate',
                  sourceProfile: null,
                })
              }
            >
              + Crea il primo profilo
            </button>
          )}
        </div>
      )}

      {/* Stato READY */}
      {loadStatus === 'ready' && selectedProfile && (
        <>
          {editor ? (
            <ProfileEditor
              mode={editor.mode}
              sourceProfile={editor.sourceProfile}
              initialSourceKind={editor.sourceKind}
              allProfiles={profiles}
              baselineProfile={baselineProfile}
              schemaParams={schema?.params ?? null}
              limits={schema?.limits}
              onCancel={() => setEditor(null)}
              onSaved={(saved) => {
                setEditor(null);
                setActionNotice({
                  kind: 'ok',
                  text:
                    editor.mode === 'edit'
                      ? `Profilo «${saved.name}» aggiornato.`
                      : `Profilo «${saved.name}» (${saved.id}) salvato.`,
                });
                void loadData({ silent: true, selectId: saved.id });
              }}
            />
          ) : (
            <>
              <ProfileStrip
                profiles={profiles}
                selectedId={selectedProfile.id}
                onSelect={(id) => {
                  setSelectedId(id);
                  setDeleteConfirmId(null);
                }}
              />

              {/* Barra di comando del profilo selezionato */}
              {(() => {
                const diffArr = Array.isArray(selectedProfile.diff) ? selectedProfile.diff : null;
                const diffCount = diffArr ? diffArr.length : null;
                const maxCls =
                  diffArr && diffArr.length > 0
                    ? maxRiskClass(diffArr.map((d) => normalizeRiskClass(d.class)))
                    : null;
                const canTriggerApply =
                  canApply && !offlineReadOnly && diffCount !== null && diffCount > 0;

                let applyBlockReason: string | null = null;
                if (!canApply) {
                  applyBlockReason = `Applicazione riservata al ruolo admin (tu: ${roleLabel}).`;
                } else if (offlineReadOnly) {
                  applyBlockReason = 'Applicazione disabilitata in modalità cache offline.';
                } else if (diffCount === null) {
                  applyBlockReason = 'Impostazioni B2 non ancora lette: impossibile pianificare.';
                } else if (diffCount === 0) {
                  applyBlockReason = 'Nessuna differenza rispetto al regolatore (0 delta).';
                }

                return (
                  <div class={styles.commandBar}>
                    <div class={styles.commandIdentity}>
                      <div class={styles.commandKicker}>
                        {selectedProfile.builtin ? (
                          <span class={styles.milestonePill}>◆ PIETRA MILIARE · SOLA LETTURA</span>
                        ) : (
                          <span class="label-tech">ID: {selectedProfile.id}</span>
                        )}
                        {maxCls && (
                          <span
                            class={styles.riskSummaryPill}
                            style={{
                              color: riskColorVar(maxCls),
                              borderColor: riskColorVar(maxCls),
                            }}
                          >
                            Rischio max: {riskLabel(maxCls)}
                          </span>
                        )}
                      </div>

                      <h2 class={styles.commandTitle}>{selectedProfile.name}</h2>

                      <div class={`${styles.commandMeta} tnum`}>
                        Aggiornato il {formatProfileTimestamp(selectedProfile.updated_at)} · Autore:{' '}
                        <strong>{selectedProfile.updated_by || '—'}</strong> ·{' '}
                        {Object.keys(selectedProfile.values || {}).length} parametri
                      </div>
                    </div>

                    <div class={styles.commandButtons}>
                      <div class={styles.applyCluster}>
                        <button
                          type="button"
                          class={styles.primaryBtn}
                          disabled={!canTriggerApply}
                          onClick={() => {
                            if (!canTriggerApply || diffCount === null) return;
                            void openPlanFromProfile(selectedProfile.id, {
                              title: `Applica profilo «${selectedProfile.name}»`,
                              subtitle: `${diffCount} ${
                                diffCount === 1 ? 'parametro' : 'parametri'
                              } da scrivere sul regolatore`,
                              onDone: () => {
                                void loadData({ silent: true, selectId: selectedProfile.id });
                              },
                            });
                          }}
                        >
                          Applica profilo al regolatore
                        </button>
                        {applyBlockReason && (
                          <span class={!canApply ? styles.applyHintWarn : styles.applyHint}>
                            {applyBlockReason}
                          </span>
                        )}
                      </div>

                      {canEdit && !offlineReadOnly && (
                        <>
                          <button
                            type="button"
                            class={styles.secondaryBtn}
                            onClick={() => {
                              setDeleteConfirmId(null);
                              setEditor({
                                mode: 'create',
                                sourceKind: 'duplicate',
                                sourceProfile: selectedProfile,
                              });
                            }}
                          >
                            Duplica profilo corrente
                          </button>

                          {!selectedProfile.builtin && (
                            <>
                              <button
                                type="button"
                                class={styles.secondaryBtn}
                                onClick={() => {
                                  setDeleteConfirmId(null);
                                  setEditor({
                                    mode: 'edit',
                                    sourceKind: 'edit',
                                    sourceProfile: selectedProfile,
                                  });
                                }}
                              >
                                Modifica / Rinomina
                              </button>

                              <button
                                type="button"
                                class={styles.dangerBtn}
                                onClick={() =>
                                  setDeleteConfirmId((cur) =>
                                    cur === selectedProfile.id ? null : selectedProfile.id,
                                  )
                                }
                              >
                                Elimina
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Conferma esplicita eliminazione */}
              {deleteConfirmId === selectedProfile.id && !selectedProfile.builtin && (
                <div class={styles.deleteConfirmBox} role="alertdialog" aria-label="Conferma eliminazione profilo">
                  <div>
                    <div class={styles.deleteConfirmText}>
                      Eliminare definitivamente il profilo <strong>«{selectedProfile.name}»</strong> (
                      <span class="mono">{selectedProfile.id}</span>)?
                    </div>
                    <div class={styles.deleteConfirmSub}>
                      L’operazione rimuove il profilo salvato dal server; le impostazioni attuali sul
                      regolatore MPPT non vengono modificate.
                    </div>
                  </div>
                  <div class={styles.deleteConfirmActions}>
                    <button
                      type="button"
                      class={styles.secondaryBtn}
                      disabled={deleteBusy}
                      onClick={() => setDeleteConfirmId(null)}
                    >
                      Annulla
                    </button>
                    <button
                      type="button"
                      class={styles.dangerBtn}
                      disabled={deleteBusy}
                      onClick={() => void handleConfirmDelete(selectedProfile)}
                    >
                      {deleteBusy ? 'Eliminazione…' : 'Conferma eliminazione'}
                    </button>
                  </div>
                </div>
              )}

              {/* Matrice comparativa a vettori di delta */}
              <DeltaMatrix
                profile={selectedProfile}
                baselineProfile={baselineProfile}
                schemaParams={schema?.params ?? null}
                schemaFallback={schemaFallback}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
