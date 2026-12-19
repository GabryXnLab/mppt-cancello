import { useComputed } from '@preact/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, getDeviceSchema, getSite, planSite } from '@/core/api/client';
import type { DeviceLimits, Schemas, SettingsValuesDecoded, SiteSettings } from '@/core/api/types';
import {
  authMode,
  currentRole,
  hasAal2,
  isAdmin,
  isRecentAuth,
} from '@/core/auth/store';
import { fmtAge } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { shouldReduceMotion } from '@/core/pwa/store';
import {
  appState,
  cachedAtTs,
  fromOfflineCache,
  isStale,
  metaInfo,
  refreshState,
  sampleAgeS,
  stateError,
  stateLoading,
} from '@/core/state/store';
import { SiteGuardsPanel } from './SiteGuardsPanel';
import { SitePlanModal } from './SitePlanModal';
import { SiteTopologySvg } from './SiteTopologySvg';
import {
  createDraftFromConfig,
  evaluateSiteDraft,
  getSiteApiCapabilities,
  resolveSiteConfig,
  roleLabelIt,
  type SiteApiCapabilities,
  type SiteApiPayload,
  type SiteEditDraft,
} from './siteData';
import styles from './SiteSection.module.css';

function StaleAgeLabel({ fallbackStatus }: { fallbackStatus: string }) {
  const age = sampleAgeS.value;
  return (
    <>
      Età ultimo campione: {age !== null ? fmtAge(age) : 'sconosciuta'} · link {fallbackStatus}.
    </>
  );
}

export default function SiteSection() {
  const scenario = getMockScenario();
  const isRealBackend = scenario === null || scenario === 'admin';

  const hasStateSig = useComputed(() => appState.value !== null);
  const hasSampleSig = useComputed(() => Boolean(appState.value?.sample));
  const settingsValsSig = useComputed(
    () => (appState.value?.settings?.values ?? null) as SettingsValuesDecoded | null,
  );
  const linkStatusSig = useComputed(() => appState.value?.link.status ?? 'offline');

  const hasState = hasStateSig.value;
  const hasSample = hasSampleSig.value;
  const settingsVals = settingsValsSig.value;
  const linkStatus = linkStatusSig.value;
  const meta = metaInfo.value;
  const stale = isStale.value;
  const offlineCache = fromOfflineCache.value;
  const cachedTs = cachedAtTs.value;
  const globalLoading = stateLoading.value;
  const globalError = stateError.value;
  const reduceMotion = shouldReduceMotion.value;

  const admin = isAdmin.value;
  const aal2 = hasAal2.value;
  const recentAuth = isRecentAuth.value;
  const mode = authMode.value;
  const role = currentRole.value;

  const [capabilities, setCapabilities] = useState<SiteApiCapabilities>({
    siteSupported: false,
    sitePlanSupported: false,
    probed: false,
  });
  const [siteApi, setSiteApi] = useState<SiteApiPayload | null>(null);
  const [schemaLimits, setSchemaLimits] = useState<DeviceLimits | null>(null);
  const [siteLoading, setSiteLoading] = useState<boolean>(false);
  const [siteError, setSiteError] = useState<string | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);

  const [draft, setDraft] = useState<SiteEditDraft | null>(null);
  const [draftDirty, setDraftDirty] = useState<boolean>(false);

  // Stato modale piano critical (be-81)
  const [planOpen, setPlanOpen] = useState<boolean>(false);
  const [pendingPatch, setPendingPatch] = useState<Partial<SiteApiPayload> | null>(null);
  const [activePlan, setActivePlan] = useState<Schemas['Plan'] | null>(null);
  const [planningBusy, setPlanningBusy] = useState<boolean>(false);
  const [planErr, setPlanErr] = useState<{
    status?: number;
    code?: string | null;
    title: string;
    detail: string;
  } | null>(null);

  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSiteResources = useCallback(async () => {
    if (!isRealBackend) {
      setCapabilities({ siteSupported: false, sitePlanSupported: false, probed: false });
      setSiteApi(null);
      setSchemaLimits(null);
      setSiteError(null);
      setSchemaError(null);
      setSiteLoading(false);
      return;
    }

    setSiteLoading(true);
    setSiteError(null);
    setSchemaError(null);

    try {
      const [caps, schemaRes] = await Promise.all([
        getSiteApiCapabilities(),
        getDeviceSchema().catch((err) => {
          if (!mountedRef.current) return null;
          setSchemaError(
            err instanceof ApiError
              ? err.detail
              : 'Impossibile leggere i limiti da /device/schema',
          );
          return null;
        }),
      ]);

      if (!mountedRef.current) return;
      setCapabilities(caps);
      setSchemaLimits(schemaRes?.limits ?? null);

      if (caps.siteSupported) {
        try {
          const siteRes = await getSite();
          if (!mountedRef.current) return;
          setSiteApi(siteRes as SiteApiPayload);
        } catch (err) {
          if (!mountedRef.current) return;
          setSiteError(
            err instanceof ApiError
              ? err.detail
              : 'Impossibile leggere /api/v1/site',
          );
        }
      } else {
        setSiteApi(null);
      }
    } finally {
      if (mountedRef.current) {
        setSiteLoading(false);
      }
    }
  }, [isRealBackend]);

  useEffect(() => {
    void loadSiteResources();
  }, [loadSiteResources]);

  const resolvedConfig = useMemo(
    () => resolveSiteConfig(siteApi, schemaLimits, meta),
    [siteApi, schemaLimits, meta],
  );

  // Sincronizza la bozza solo quando non ci sono modifiche locali in corso
  useEffect(() => {
    if (!draftDirty || !draft) {
      setDraft(createDraftFromConfig(resolvedConfig));
    }
  }, [resolvedConfig, draftDirty, draft]);

  const effectiveDraft = draft ?? createDraftFromConfig(resolvedConfig);

  const handleChangeDraft = (next: SiteEditDraft) => {
    setDraft(next);
    setDraftDirty(true);
  };

  const handleResetDraft = () => {
    setDraft(createDraftFromConfig(resolvedConfig));
    setDraftDirty(false);
  };

  const handleOpenPlan = async () => {
    if (!admin || !capabilities.sitePlanSupported) return;
    const check = evaluateSiteDraft(resolvedConfig, effectiveDraft);
    if (!check.valid || Object.keys(check.patch).length === 0) return;

    setPendingPatch(check.patch);
    setActivePlan(null);
    setPlanErr(null);
    setPlanningBusy(true);
    setPlanOpen(true);

    try {
      const plan = await planSite(check.patch as Partial<SiteSettings>);
      if (!mountedRef.current) return;
      setActivePlan(plan);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        setPlanErr({
          status: err.status,
          code: err.code,
          title: err.title,
          detail: err.detail,
        });
      } else {
        setPlanErr({
          title: 'Errore pianificazione sito',
          detail: err instanceof Error ? err.message : 'Richiesta fallita',
        });
      }
    } finally {
      if (mountedRef.current) {
        setPlanningBusy(false);
      }
    }
  };

  const handleRetryAll = () => {
    void Promise.all([refreshState(), loadSiteResources()]);
  };

  const handlePlanApplied = () => {
    setDraftDirty(false);
    void loadSiteResources();
  };

  // --- Stato caricamento iniziale (?__state=loading o bootstrap) ---
  if ((scenario === 'loading' || globalLoading) && !hasState) {
    return (
      <section class={styles.page} aria-busy="true">
        <header class={styles.pageHeader}>
          <div>
            <div class="label-tech">SITO · TOPOLOGIA &amp; GUARDIE</div>
            <h1 class={styles.pageTitle}>Impostazioni del sito</h1>
          </div>
          <div class={styles.headerMeta}>
            <span class={styles.statusChip}>SINCRONIZZAZIONE…</span>
          </div>
        </header>
        <div class={styles.workspaceGrid}>
          <div class={`${styles.skeletonBox} ${reduceMotion ? styles.noMotion : ''}`}>
            <span class="label-tech">TAVOLA TOPOLOGICA · CARICAMENTO</span>
            <div class={styles.skeletonBar} />
            <div class={styles.skeletonBlock} />
          </div>
          <div class={`${styles.skeletonBox} ${reduceMotion ? styles.noMotion : ''}`}>
            <span class="label-tech">GUARDIE DI SITO · CARICAMENTO</span>
            <div class={styles.skeletonBar} />
            <div class={styles.skeletonBar} />
            <div class={styles.skeletonBar} />
          </div>
        </div>
      </section>
    );
  }

  // --- Stato errore globale ---
  if (scenario === 'error' || (!hasState && globalError)) {
    return (
      <section class={styles.page}>
        <header class={styles.pageHeader}>
          <div>
            <div class="label-tech">SITO · TOPOLOGIA &amp; GUARDIE</div>
            <h1 class={styles.pageTitle}>Impostazioni del sito</h1>
          </div>
        </header>
        <div class={styles.errorStatePanel} role="alert">
          <div class="label-tech" style={{ color: 'var(--risk-critical)' }}>
            COLLEGAMENTO BACKEND ASSENTE
          </div>
          <h2 class={styles.errorTitle}>Impossibile acquisire lo stato del sito</h2>
          <p class={styles.errorDesc}>
            {globalError || 'Il servizio mpptd non risponde. Verifica il collegamento di rete.'}
          </p>
          <button type="button" class={styles.primaryBtn} onClick={handleRetryAll}>
            Riprova ora
          </button>
        </div>
      </section>
    );
  }

  const isEmpty = scenario === 'empty' || (hasState && !hasSample);

  return (
    <div class={styles.page}>
      <header class={styles.pageHeader}>
        <div>
          <div class="label-tech">SITO · TOPOLOGIA &amp; GUARDIE</div>
          <h1 class={styles.pageTitle}>Impianto, interblocchi e guardie</h1>
        </div>
        <div class={styles.headerMeta}>
          <span
            class={`${styles.statusChip} ${
              resolvedConfig.linkPower === 'load' ? styles.chipInterlock : ''
            } mono`}
          >
            link_power={resolvedConfig.linkPower}
          </span>
          <span class={`${styles.statusChip} mono`}>
            {roleLabelIt(role).toUpperCase()}
            {admin ? (aal2 ? ' · AAL2' : '') : ''}
          </span>
          <button
            type="button"
            class={styles.refreshBtn}
            onClick={handleRetryAll}
            disabled={siteLoading}
          >
            {siteLoading ? 'Aggiorno…' : 'Aggiorna'}
          </button>
        </div>
      </header>

      {/* Avvisi contestuali stato stale / offline / empty */}
      {isEmpty && (
        <div class={styles.contextBanner} role="status">
          <span class="label-tech">TELEMETRIA NON ANCORA DISPONIBILE</span>
          <span>
            Nessun campione ricevuto dal regolatore: lo schema mostra il cablaggio fisico reale e
            le guardie configurate sul sito.
          </span>
        </div>
      )}

      {!isEmpty && (stale || offlineCache) && (
        <div class={`${styles.contextBanner} ${styles.contextBannerWarn}`} role="status">
          <span class="label-tech" style={{ color: 'var(--risk-caution)' }}>
            {offlineCache ? 'CACHE OFFLINE' : 'DATI NON AGGIORNATI (STALE)'}
          </span>
          <span class="tnum">
            {offlineCache && cachedTs ? (
              `Ultima lettura salvata ${fmtAge(Math.floor(Date.now() / 1000) - cachedTs)}.`
            ) : (
              <StaleAgeLabel fallbackStatus={linkStatus} />
            )}{' '}
            I valori live nello schema sono attenuati.
          </span>
        </div>
      )}

      <div class={styles.workspaceGrid}>
        <SiteTopologySvg
          loading={globalLoading}
          stale={stale}
          offlineCache={offlineCache}
          config={resolvedConfig}
          reduceMotion={reduceMotion}
        />

        <SiteGuardsPanel
          config={resolvedConfig}
          draft={effectiveDraft}
          capabilities={capabilities}
          isAdmin={admin}
          hasAal2={aal2}
          isRecentAuth={recentAuth}
          authMode={mode}
          currentRole={role}
          settingsValues={settingsVals}
          meta={meta}
          siteLoading={siteLoading}
          siteError={siteError}
          schemaError={schemaError}
          onChangeDraft={handleChangeDraft}
          onResetDraft={handleResetDraft}
          onSubmitPlan={() => void handleOpenPlan()}
          onRetryLoad={handleRetryAll}
        />
      </div>

      <SitePlanModal
        open={planOpen}
        patch={pendingPatch}
        plan={activePlan}
        loadingPlan={planningBusy}
        planError={planErr}
        onPlanUpdated={(next) => {
          setActivePlan(next);
          setPlanErr(null);
        }}
        onPlanFailed={(err) => {
          setActivePlan(null);
          setPlanErr(err);
        }}
        onApplied={handlePlanApplied}
        onClose={() => {
          setPlanOpen(false);
          setPlanErr(null);
        }}
      />
    </div>
  );
}
