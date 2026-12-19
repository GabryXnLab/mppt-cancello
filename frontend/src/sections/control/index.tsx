import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ApiError,
  getDeviceSchema,
  getSettings,
  refreshSettings,
} from '@/core/api/client';
import type {
  DeviceParamSchema,
  DeviceSchemaResponse,
  Schemas,
  SettingsValuesDecoded,
} from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { fmtAge } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { openPlanFromSteps } from '@/core/plan/engine';
import {
  appState,
  fromOfflineCache,
  isStale,
  nowSec,
  refreshState,
} from '@/core/state/store';
import { CommandsDeck } from './CommandsDeck';
import { DraftDock, type DirtyParamEntry } from './DraftDock';
import { HistoryTimeline } from './HistoryTimeline';
import { ParamRack } from './ParamRack';
import { VoltageRuler } from './VoltageRuler';
import {
  getParamDraftValue,
  summarizeDecodedSnapshot,
  type RulerVoltageKey,
} from './controlMeta';
import styles from './ControlSection.module.css';

type BankId = 'params' | 'commands' | 'history';

type LoadStatus = 'loading' | 'ready' | 'empty_b2' | 'error';

interface SchemaErrorInfo {
  status?: number;
  code?: string | null;
  title: string;
  detail: string;
}

export default function ControlSection() {
  const [activeBank, setActiveBank] = useState<BankId>('params');
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [schema, setSchema] = useState<DeviceSchemaResponse | null>(null);
  const [settingsData, setSettingsData] = useState<Schemas['SettingsValues'] | null>(null);
  const [fetchedAtSec, setFetchedAtSec] = useState<number | null>(null);
  const [schemaError, setSchemaError] = useState<SchemaErrorInfo | null>(null);

  const [selectedVoltageKey, setSelectedVoltageKey] = useState<RulerVoltageKey>('cutoff_voltage');
  const [drafts, setDrafts] = useState<Record<string, number>>({});

  const [refreshBusy, setRefreshBusy] = useState<boolean>(false);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [historyRefreshToken, setHistoryRefreshToken] = useState<number>(0);

  const timersRef = useRef<number[]>([]);

  const clearScheduledRefreshes = () => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  };

  useEffect(() => {
    return () => clearScheduledRefreshes();
  }, []);

  const loadSchemaAndSettings = async (opts?: { silent?: boolean }) => {
    const scenario = getMockScenario();
    if (scenario === 'empty') {
      setSchema(null);
      setSettingsData(null);
      setSchemaError(null);
      setLoadStatus('empty_b2');
      return;
    }

    if (!opts?.silent) {
      setLoadStatus('loading');
    }
    setSchemaError(null);

    try {
      const [schemaRes, settingsRes] = await Promise.all([
        getDeviceSchema(),
        getSettings().catch((err) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        }),
      ]);
      setSchema(schemaRes);
      setSettingsData(settingsRes);
      setFetchedAtSec(Math.floor(Date.now() / 1000));
      setLoadStatus('ready');
    } catch (err) {
      if (err instanceof ApiError && err.status === 503 && err.code !== 'link') {
        setSchema(null);
        setSettingsData(null);
        setSchemaError({
          status: err.status,
          code: err.code,
          title: err.title,
          detail: err.detail,
        });
        setLoadStatus('empty_b2');
        return;
      }

      const info: SchemaErrorInfo =
        err instanceof ApiError
          ? {
              status: err.status,
              code: err.code,
              title: err.title,
              detail: err.detail,
            }
          : {
              title: 'Errore di caricamento',
              detail: err instanceof Error ? err.message : 'Richiesta non riuscita',
            };
      setSchemaError(info);
      setLoadStatus('error');
    }
  };

  useEffect(() => {
    void loadSchemaAndSettings();
  }, []);

  // Se lo stream SSE `settings` aggiorna `appState.value.settings`, ricarica schema e storia
  const stateSettingsRef = appState.value?.settings;
  const lastSeenStateSettings = useRef(stateSettingsRef);
  useEffect(() => {
    if (stateSettingsRef && stateSettingsRef !== lastSeenStateSettings.current) {
      lastSeenStateSettings.current = stateSettingsRef;
      if (getMockScenario() !== 'empty' && getMockScenario() !== 'error') {
        void loadSchemaAndSettings({ silent: true });
        setHistoryRefreshToken((n) => n + 1);
      }
    }
  }, [stateSettingsRef]);

  const handleRefreshSettings = async () => {
    if (!isOperator.value || refreshBusy) return;
    setRefreshBusy(true);
    setRefreshNotice(null);
    clearScheduledRefreshes();

    try {
      await refreshSettings();
      setRefreshNotice(
        'Lettura B2 accodata sul poller: aggiornamento in corso (qualche secondo)…',
      );
      const t1 = window.setTimeout(() => {
        void refreshState();
        void loadSchemaAndSettings({ silent: true });
      }, 2200);
      const t2 = window.setTimeout(() => {
        void refreshState();
        void loadSchemaAndSettings({ silent: true });
        setHistoryRefreshToken((n) => n + 1);
        setRefreshNotice(null);
      }, 5000);
      timersRef.current.push(t1, t2);
    } catch (err) {
      setRefreshNotice(
        err instanceof ApiError
          ? `Rilettura rifiutata: ${err.detail}`
          : 'Impossibile richiedere la rilettura B2',
      );
    } finally {
      setRefreshBusy(false);
    }
  };

  const scenario = getMockScenario();
  const baseAge =
    scenario === 'stale' || scenario === 'offline'
      ? appState.value?.settings?.age_s ?? settingsData?.age_s ?? null
      : settingsData?.age_s ?? appState.value?.settings?.age_s ?? null;

  const liveSettingsAgeS =
    baseAge == null
      ? null
      : scenario === 'stale' || scenario === 'offline' || fetchedAtSec == null
        ? baseAge
        : baseAge + Math.max(0, nowSec.value - fetchedAtSec);

  const settingsTooOld = liveSettingsAgeS !== null && liveSettingsAgeS > 15 * 60;
  const stale = isStale.value || settingsTooOld;
  const linkStatus = appState.value?.link.status ?? 'offline';

  const params = schema?.params ?? [];
  const paramsByKey = new Map<string, DeviceParamSchema>(params.map((p) => [p.key, p]));
  const settingsValues = (settingsData?.values ??
    appState.value?.settings?.values ??
    null) as SettingsValuesDecoded | null;

  // Voci modificate rispetto a current dello schema
  const dirtyEntries: DirtyParamEntry[] = [];
  for (const param of params) {
    if (!Object.prototype.hasOwnProperty.call(drafts, param.key)) continue;
    const val = getParamDraftValue(param, drafts);
    if (param.current !== null && val !== param.current) {
      dirtyEntries.push({ param, value: val });
    }
  }

  const handleChangeDraft = (key: string, value: number) => {
    const param = paramsByKey.get(key);
    setDrafts((prev) => {
      if (param && param.current === value) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: value };
    });
  };

  const handleResetDraft = (key: string) => {
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleResetAllDrafts = () => {
    setDrafts({});
  };

  const handlePrepareBatchPlan = (steps: Schemas['StepBody'][]) => {
    void openPlanFromSteps(steps, {
      title:
        steps.length === 1
          ? `Modifica ${paramsByKey.get(steps[0].type === 'write' ? steps[0].key : '')?.label.it || 'parametro'}`
          : `Taratura di ${steps.length} parametri B2`,
      subtitle: 'Scrittura registri D0 con verifica post-scrittura su B2',
      onDone: (applied) => {
        if (applied?.state === 'applied') {
          setDrafts({});
        }
        void loadSchemaAndSettings({ silent: true });
        setHistoryRefreshToken((n) => n + 1);
      },
    });
  };

  const liveBattV =
    typeof appState.value?.sample?.batt_v === 'number' ? appState.value.sample.batt_v : null;
  const cachedValuesForOffline =
    loadStatus === 'error' && fromOfflineCache.value && settingsValues
      ? (settingsValues as Record<string, unknown>)
      : null;

  return (
    <section class={styles.section}>
      {/* Intestazione sezione + età B2 + rileggi impostazioni */}
      <header class={styles.header}>
        <div>
          <span class="label-tech">CONTROLLO REGOLATORE · MPPT AP60C</span>
          <h1 class={styles.title}>Taratura, comandi e storia B2</h1>
        </div>

        <div class={styles.headerRight}>
          <div class={styles.agePill}>
            <span class={styles.ageLabel}>ETÀ LETTURA B2</span>
            <span
              class={`${styles.ageValue} ${settingsTooOld || stale ? styles.ageWarn : ''} tnum`}
            >
              {liveSettingsAgeS == null ? 'Non letta' : fmtAge(liveSettingsAgeS)}
            </span>
          </div>

          <button
            type="button"
            class={styles.refreshBtn}
            disabled={!isOperator.value || refreshBusy}
            onClick={() => void handleRefreshSettings()}
            title={
              isOperator.value
                ? 'Accoda una nuova lettura B2 dal regolatore'
                : 'Richiede ruolo operator'
            }
          >
            <span>{refreshBusy ? 'Invio…' : 'Rileggi impostazioni'}</span>
            {!isOperator.value && (
              <span class="mono" style={{ fontSize: '0.68rem', color: 'var(--ink-muted)' }}>
                (operator)
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Banner ruoli e stato freschezza / stale */}
      {!isOperator.value ? (
        <div class={styles.noticeStrip}>
          <span>
            <strong>Sola lettura (ruolo: {currentRole.value || 'viewer'}):</strong> puoi consultare
            righello, parametri, comandi e storia B2. Per agire servono i ruoli{' '}
            <code>operator</code> o <code>admin</code>.
          </span>
        </div>
      ) : !isAdmin.value ? (
        <div class={styles.noticeStrip}>
          <span>
            <strong>Ruolo operator:</strong> comandi rapidi (safe), rilettura B2 e parametri di
            fascia/crepuscolare (caution) abilitati; soglie di tensione, blocco carica e uscita DC
            richiedono <code>admin</code>.
          </span>
        </div>
      ) : null}

      {(isStale.value || fromOfflineCache.value || settingsTooOld) && (
        <div class={`${styles.noticeStrip} ${styles.noticeStale}`}>
          <span>
            {fromOfflineCache.value
              ? 'Dati dalla cache offline locale: il collegamento al server non è attivo.'
              : linkStatus !== 'online'
                ? `Collegamento Elfin ${linkStatus === 'silent' ? 'muto' : 'giù'}: valori non aggiornati in tempo reale.`
                : settingsTooOld
                  ? 'Impostazioni B2 più vecchie di 15 minuti: la guardia di sicurezza richiede una rilettura prima di scrivere.'
                  : 'Campione marcato stale: verifica l’età della lettura prima di modificare soglie.'}
          </span>
          {isOperator.value && !fromOfflineCache.value && (
            <button
              type="button"
              class={styles.secondaryBtn}
              style={{ minHeight: '36px' }}
              onClick={() => void handleRefreshSettings()}
            >
              Rileggi B2
            </button>
          )}
        </div>
      )}

      {refreshNotice && (
        <div class={`${styles.noticeStrip} ${styles.noticeInfo}`}>
          <span>{refreshNotice}</span>
        </div>
      )}

      {/* Navigazione interna a 3 banchi */}
      <nav class={styles.bankNav} role="tablist" aria-label="Banchi controllo regolatore">
        <button
          type="button"
          role="tab"
          aria-selected={activeBank === 'params'}
          class={`${styles.bankTab} ${activeBank === 'params' ? styles.bankTabActive : ''}`}
          onClick={() => setActiveBank('params')}
        >
          <div>
            <div class={styles.bankTabTitle}>Taratura parametri</div>
            <div class={styles.bankTabMeta}>
              {schema ? `${params.length} registri B2` : 'Righello & D0'}
            </div>
          </div>
          {dirtyEntries.length > 0 && (
            <span class={`${styles.dirtyBadge} tnum`}>{dirtyEntries.length} mod.</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeBank === 'commands'}
          class={`${styles.bankTab} ${activeBank === 'commands' ? styles.bankTabActive : ''}`}
          onClick={() => setActiveBank('commands')}
        >
          <div>
            <div class={styles.bankTabTitle}>Comandi e azioni a tempo</div>
            <div class={styles.bankTabMeta}>C0 · sicura LOAD · timer</div>
          </div>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeBank === 'history'}
          class={`${styles.bankTab} ${activeBank === 'history' ? styles.bankTabActive : ''}`}
          onClick={() => setActiveBank('history')}
        >
          <div>
            <div class={styles.bankTabTitle}>Storia modifiche B2</div>
            <div class={styles.bankTabMeta}>Diff & tastierino</div>
          </div>
        </button>
      </nav>

      {/* Banco 1: Taratura parametri */}
      {activeBank === 'params' && (
        <div class={stale ? styles.staleDim : undefined}>
          {loadStatus === 'loading' && (
            <div class={styles.stateBox}>
              <span class="label-tech">CARICAMENTO SCHEMA E IMPOSTAZIONI B2…</span>
              <p class={styles.stateDesc}>
                Lettura tabella parametri, limiti effettivi del sito e valori correnti del regolatore.
              </p>
            </div>
          )}

          {loadStatus === 'empty_b2' && (
            <div class={styles.stateBox}>
              <span class="label-tech">IMPOSTAZIONI B2 NON ANCORA LETTE (503)</span>
              <h2 class={styles.stateTitle}>In attesa della prima risposta B2 del regolatore</h2>
              <p class={styles.stateDesc}>
                {schemaError?.detail ||
                  'Il backend calcola limiti effettivi e parametri modificabili a partire dalla prima lettura B2 valida del regolatore.'}
              </p>
              <div class={styles.stateActions}>
                {isOperator.value && (
                  <button
                    type="button"
                    class={styles.primaryBtn}
                    disabled={refreshBusy}
                    onClick={() => void handleRefreshSettings()}
                  >
                    {refreshBusy ? 'Richiesta in corso…' : 'Rileggi impostazioni'}
                  </button>
                )}
                <button
                  type="button"
                  class={styles.secondaryBtn}
                  onClick={() => void loadSchemaAndSettings()}
                >
                  Ricontrolla ora
                </button>
              </div>
            </div>
          )}

          {loadStatus === 'error' && cachedValuesForOffline && (
            <div class={styles.stateBox}>
              <span class="label-tech">SOLA LETTURA DA CACHE OFFLINE</span>
              <h2 class={styles.stateTitle}>Schema dinamico non raggiungibile offline</h2>
              <p class={styles.stateDesc}>
                Impossibile contattare <code>/device/schema</code> ({schemaError?.detail}). Puoi
                comunque consultare l'ultima istantanea B2 salvata in cache locale.
              </p>
              <div class={styles.offlineGrid}>
                {summarizeDecodedSnapshot(cachedValuesForOffline).map((cell) => (
                  <div key={cell.key} class={styles.offlineCell}>
                    <span class="label-tech">{cell.label}</span>
                    <span class="tnum">{cell.valueText}</span>
                  </div>
                ))}
              </div>
              <div class={styles.stateActions}>
                <button
                  type="button"
                  class={styles.secondaryBtn}
                  onClick={() => void loadSchemaAndSettings()}
                >
                  Riprova connessione
                </button>
              </div>
            </div>
          )}

          {loadStatus === 'error' && !cachedValuesForOffline && (
            <div class={styles.stateBox} style={{ borderColor: 'var(--risk-critical)' }}>
              <span class="label-tech">
                ERRORE CARICAMENTO {schemaError?.status ? `HTTP ${schemaError.status}` : ''}
                {schemaError?.code ? ` · ${schemaError.code}` : ''}
              </span>
              <h2 class={styles.stateTitle}>{schemaError?.title || 'Impossibile leggere lo schema'}</h2>
              <p class={styles.stateDesc}>{schemaError?.detail}</p>
              <div class={styles.stateActions}>
                <button
                  type="button"
                  class={styles.primaryBtn}
                  onClick={() => void loadSchemaAndSettings()}
                >
                  Riprova
                </button>
              </div>
            </div>
          )}

          {loadStatus === 'ready' && schema && (
            <>
              <VoltageRuler
                paramsByKey={paramsByKey}
                limits={schema.limits}
                settingsValues={settingsValues}
                drafts={drafts}
                liveBattV={liveBattV}
                stale={isStale.value}
                selectedKey={selectedVoltageKey}
                onSelectKey={setSelectedVoltageKey}
                onChangeDraft={handleChangeDraft}
                onResetDraft={handleResetDraft}
              />

              <div style={{ marginTop: 'var(--space-6)' }}>
                <ParamRack
                  params={params}
                  paramsByKey={paramsByKey}
                  limits={schema.limits}
                  settingsValues={settingsValues}
                  drafts={drafts}
                  onChangeDraft={handleChangeDraft}
                  onResetDraft={handleResetDraft}
                />
              </div>

              <DraftDock
                entries={dirtyEntries}
                settingsAgeS={liveSettingsAgeS}
                linkOffline={linkStatus !== 'online'}
                onResetOne={handleResetDraft}
                onResetAll={handleResetAllDrafts}
                onRefreshSettings={() => void handleRefreshSettings()}
                onPreparePlan={handlePrepareBatchPlan}
              />
            </>
          )}
        </div>
      )}

      {/* Banco 2: Comandi e azioni a tempo */}
      {activeBank === 'commands' && (
        <div class={stale ? styles.staleDim : undefined}>
          <CommandsDeck
            commands={schema?.commands ?? []}
            schemaReady={loadStatus === 'ready' && Boolean(schema)}
            onActionDone={() => {
              void loadSchemaAndSettings({ silent: true });
              setHistoryRefreshToken((n) => n + 1);
            }}
          />
        </div>
      )}

      {/* Banco 3: Storia modifiche B2 */}
      {activeBank === 'history' && <HistoryTimeline refreshToken={historyRefreshToken} />}
    </section>
  );
}
