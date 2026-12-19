import { useEffect, useState } from 'preact/hooks';
import {
  ApiError,
  getAutomation,
  getDeviceSchema,
  getMacros,
  getScripts,
} from '@/core/api/client';
import type { DeviceCommandSchema, DeviceParamSchema } from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { fmtDateTime, fmtDuration } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { navigate } from '@/core/router';
import {
  automationState,
  fromOfflineCache,
  isStale,
  nowSec,
} from '@/core/state/store';
import {
  FALLBACK_COMMANDS,
  FALLBACK_PARAMS,
  type FlowLabTab,
  type MacroItem,
  type ScriptItem,
} from './flowsHelpers';
import { MacroLab } from './MacroLab';
import { ScriptLab } from './ScriptLab';
import styles from './FlowsSection.module.css';

type LoadStatus = 'loading' | 'ready' | 'error';

interface LoadErrorInfo {
  title: string;
  detail: string;
}

export default function FlowsSection() {
  const [activeLab, setActiveLab] = useState<FlowLabTab>(() => {
    if (typeof window !== 'undefined') {
      const lab = new URLSearchParams(window.location.search).get('lab');
      if (lab === 'scripts') return 'scripts';
    }
    return 'macros';
  });

  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading');
  const [loadError, setLoadError] = useState<LoadErrorInfo | null>(null);
  const [macros, setMacros] = useState<MacroItem[]>([]);
  const [scripts, setScripts] = useState<ScriptItem[]>([]);
  const [commands, setCommands] = useState<DeviceCommandSchema[]>(FALLBACK_COMMANDS);
  const [params, setParams] = useState<DeviceParamSchema[]>(FALLBACK_PARAMS);
  const [schemaUnavailableNote, setSchemaUnavailableNote] = useState<string | null>(null);

  const loadAll = async (opts?: { silent?: boolean }) => {
    const scenario = getMockScenario();

    if (scenario === 'empty') {
      setMacros([]);
      setScripts([]);
      setCommands(FALLBACK_COMMANDS);
      setParams(FALLBACK_PARAMS);
      setSchemaUnavailableNote('Modalità demo vuota: elenco comandi e parametri di base.');
      setLoadError(null);
      setLoadStatus('ready');
      return;
    }

    if (!opts?.silent) {
      setLoadStatus('loading');
    }
    setLoadError(null);

    try {
      const [macrosRes, scriptsRes, autoRes, schemaRes] = await Promise.all([
        getMacros(),
        getScripts(),
        getAutomation().catch(() => null),
        getDeviceSchema().catch((err) => {
          if (err instanceof ApiError && err.status === 503 && err.code !== 'link') {
            return null;
          }
          throw err;
        }),
      ]);

      setMacros(macrosRes.items || []);
      setScripts(scriptsRes.items || []);
      if (autoRes) {
        automationState.value = autoRes;
      }

      if (schemaRes) {
        setCommands(schemaRes.commands.length > 0 ? schemaRes.commands : FALLBACK_COMMANDS);
        setParams(schemaRes.params.length > 0 ? schemaRes.params : FALLBACK_PARAMS);
        setSchemaUnavailableNote(null);
      } else {
        setCommands(FALLBACK_COMMANDS);
        setParams(FALLBACK_PARAMS);
        setSchemaUnavailableNote('Impostazioni B2 non ancora lette dal regolatore (503)');
      }

      setLoadStatus('ready');
    } catch (err) {
      const info: LoadErrorInfo =
        err instanceof ApiError
          ? { title: err.title, detail: err.detail }
          : {
              title: 'Impossibile caricare macro e script',
              detail: err instanceof Error ? err.message : 'Errore di comunicazione con mpptd.',
            };
      setLoadError(info);
      setLoadStatus('error');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const role = currentRole.value;
  const roleBadgeText = isAdmin.value
    ? 'ADMIN · COMPLETO'
    : isOperator.value
      ? 'OPERATOR · BOZZE E SOLA NOTIFICA'
      : `VIEWER · SOLA LETTURA (${role || 'ospite'})`;

  const roleBadgeClass = isAdmin.value
    ? `${styles.roleTag} ${styles.roleTagAdmin}`
    : !isOperator.value
      ? `${styles.roleTag} ${styles.roleTagViewer}`
      : styles.roleTag;

  const auto = automationState.value;
  const paused = Boolean(auto?.paused);
  const pausedUntil = auto?.paused_until ?? null;
  const pauseRemainingS = pausedUntil ? Math.max(0, pausedUntil - nowSec.value) : null;

  const stale = isStale.value || fromOfflineCache.value;

  return (
    <section class={styles.root} aria-label="Macro e script Rhai">
      <header class={styles.header}>
        <div class={styles.titleBlock}>
          <div class={styles.kickerRow}>
            <span class="label-tech">AUTOMAZIONI · LABORATORIO FLUSSI</span>
            <span class={roleBadgeClass}>{roleBadgeText}</span>
          </div>
          <h1 class={styles.title}>Macro e script Rhai</h1>
          <p class={styles.subtitle}>
            Sequenze multi-passo sul regolatore e script sandbox con controllo sintassi e dry-run.
          </p>
        </div>

        <div class={styles.labSwitcher} role="tablist" aria-label="Selettore laboratorio">
          <button
            type="button"
            role="tab"
            aria-selected={activeLab === 'macros'}
            class={`${styles.labTab} ${activeLab === 'macros' ? styles.labTabActive : ''}`}
            onClick={() => setActiveLab('macros')}
          >
            <span class={styles.tabIndex}>01</span>
            <span>Binario Macro</span>
            <span class={`${styles.tabCount} tnum`}>{macros.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeLab === 'scripts'}
            class={`${styles.labTab} ${activeLab === 'scripts' ? styles.labTabActive : ''}`}
            onClick={() => setActiveLab('scripts')}
          >
            <span class={styles.tabIndex}>02</span>
            <span>Laboratorio Rhai</span>
            <span class={`${styles.tabCount} tnum`}>{scripts.length}</span>
          </button>
        </div>
      </header>

      {paused && (
        <div class={styles.bannerWarn} role="status">
          <div class={styles.bannerWarnLead}>
            <span class={styles.bannerDot} />
            <div>
              <div class={styles.bannerText}>
                <strong>Automazioni globali in pausa</strong> — gli scatti automatici di script e regole sono sospesi.
              </div>
              <div class={`${styles.bannerMeta} tnum`}>
                {pausedUntil
                  ? `Ripresa alle ${fmtDateTime(pausedUntil)} (tra ${fmtDuration(pauseRemainingS)})`
                  : 'Pausa manuale senza scadenza automatica'}
              </div>
            </div>
          </div>
          <button
            type="button"
            class={styles.bannerAction}
            onClick={() => navigate('/automazioni/regole')}
          >
            Gestisci in Regole →
          </button>
        </div>
      )}

      {stale && (
        <div class={styles.bannerStale} role="status">
          <span>
            ▲ Telemetria non recente o offline: le verifiche <strong>EXPECT</strong> e le simulazioni{' '}
            <strong>Dry-Run</strong> potrebbero valutare campioni mancanti o obsoleti.
          </span>
        </div>
      )}

      {loadStatus === 'loading' && (
        <div class={styles.stateBox} aria-busy="true">
          <div class={styles.stateHeader}>
            <div class={styles.pulseDot} />
            <span class="label-tech">CARICAMENTO MACRO, SCRIPT RHAI E SCHEMA DISPOSITIVO…</span>
          </div>
          <div class={styles.skeletonLines}>
            <div class={styles.skeletonRow} />
            <div class={styles.skeletonRow} />
            <div class={styles.skeletonRow} />
          </div>
        </div>
      )}

      {loadStatus === 'error' && loadError && (
        <div class={styles.errorBox} role="alert">
          <h2 class={styles.errorTitle}>{loadError.title}</h2>
          <p class={styles.errorDetail}>{loadError.detail}</p>
          <button type="button" class={styles.btnPrimary} onClick={() => void loadAll()}>
            Riprova caricamento
          </button>
        </div>
      )}

      {loadStatus === 'ready' && activeLab === 'macros' && (
        <MacroLab
          items={macros}
          commands={commands}
          params={params}
          schemaUnavailableNote={schemaUnavailableNote}
          onRefresh={() => loadAll({ silent: true })}
        />
      )}

      {loadStatus === 'ready' && activeLab === 'scripts' && (
        <ScriptLab
          items={scripts}
          params={params}
          onRefresh={() => loadAll({ silent: true })}
        />
      )}
    </section>
  );
}
