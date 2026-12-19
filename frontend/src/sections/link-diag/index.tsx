import { useComputed } from '@preact/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ApiError,
  confirmLinkIdentity,
  getDeviceInfo,
  getFrames,
  getLink,
  getMeta,
  refreshDeviceInfo,
} from '@/core/api/client';
import type { DeviceInfo, Schemas } from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { getMockScenario } from '@/core/mock/scenarios';
import { shouldReduceMotion } from '@/core/pwa/store';
import {
  appState,
  fromOfflineCache,
  isStale,
  metaInfo,
  refreshState,
} from '@/core/state/store';
import { FrameAnalyzer } from './FrameAnalyzer';
import {
  buildMockLinkAndFrames,
  getLinkDiagCapabilities,
  normalizeLinkData,
  type LinkDiagCapabilities,
} from './linkDiagData';
import styles from './LinkDiagSection.module.css';
import { LinkSimMonitor } from './LinkSimMonitor';
import { RawConsole } from './RawConsole';

const INITIAL_CAPS: LinkDiagCapabilities = {
  deviceInfoSupported: false,
  deviceInfoRefreshSupported: false,
  identityConfirmSupported: false,
  probed: false,
};

export default function LinkDiagSection() {
  const scenario = getMockScenario();
  const isRealBackend = scenario === null || scenario === 'admin';

  const liveLinkStatusSig = useComputed(() => appState.value?.link.status);
  const liveIdentityOkSig = useComputed(() => appState.value?.link.identity_ok);
  const liveLastErrorSig = useComputed(() => appState.value?.last_error ?? null);

  const liveLinkStatus = liveLinkStatusSig.value;
  const liveIdentityOk = liveIdentityOkSig.value;
  const liveLastError = liveLastErrorSig.value;
  const globalMeta = metaInfo.value;
  const stale = isStale.value || scenario === 'stale' || scenario === 'offline';
  const offline = fromOfflineCache.value;
  const reduceMotion = shouldReduceMotion.value;
  const admin = isAdmin.value;
  const operator = isOperator.value;
  const role = currentRole.value;

  const [fallbackMeta, setFallbackMeta] = useState<Schemas['Meta'] | null>(null);
  const meta = globalMeta ?? fallbackMeta;
  const tz = meta?.tz || 'Europe/Rome';

  const [capabilities, setCapabilities] = useState<LinkDiagCapabilities>(INITIAL_CAPS);
  const [linkRaw, setLinkRaw] = useState<Schemas['Link'] | null>(null);
  const [frames, setFrames] = useState<Schemas['Frame'][]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [framesError, setFramesError] = useState<string | null>(null);
  const [lastFetchedSec, setLastFetchedSec] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);

  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [deviceInfoLoading, setDeviceInfoLoading] = useState<boolean>(false);
  const [deviceInfoError, setDeviceInfoError] = useState<string | null>(null);
  const [deviceInfoRefreshing, setDeviceInfoRefreshing] = useState<boolean>(false);

  const [confirmingIdentity, setConfirmingIdentity] = useState<boolean>(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityFeedback, setIdentityFeedback] = useState<string | null>(null);

  const [externalRawLoad, setExternalRawLoad] = useState<{ seq: number; bytes: string[] } | null>(null);
  const rawSeqRef = useRef<number>(0);

  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDeviceInfo = useCallback(async () => {
    setDeviceInfoLoading(true);
    setDeviceInfoError(null);
    try {
      const info = await getDeviceInfo();
      if (!mountedRef.current) return;
      setDeviceInfo(info);
    } catch (err) {
      if (!mountedRef.current) return;
      setDeviceInfoError(
        err instanceof ApiError ? err.detail : 'Impossibile leggere le informazioni hardware B1.',
      );
    } finally {
      if (mountedRef.current) {
        setDeviceInfoLoading(false);
      }
    }
  }, []);

  const loadAll = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (scenario === 'loading') {
        setLoading(true);
        setErrorMsg(null);
        return;
      }
      if (scenario === 'error') {
        setLinkRaw(null);
        setFrames([]);
        setLoading(false);
        setRefreshing(false);
        setErrorMsg('Servizio diagnostica collegamento non raggiungibile (503).');
        return;
      }
      if (
        scenario === 'empty' ||
        scenario === 'stale' ||
        scenario === 'offline' ||
        scenario === 'alarm'
      ) {
        const mock = buildMockLinkAndFrames(scenario);
        setCapabilities(INITIAL_CAPS);
        setLinkRaw(mock.link);
        setFrames(mock.frames);
        setDeviceInfo(mock.deviceInfo);
        setLoading(false);
        setRefreshing(false);
        setErrorMsg(null);
        setFramesError(null);
        setLastFetchedSec(Math.floor(Date.now() / 1000));
        return;
      }

      if (!opts?.silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setErrorMsg(null);
      setFramesError(null);

      try {
        const caps = await getLinkDiagCapabilities();
        if (!mountedRef.current) return;
        setCapabilities(caps);

        const [linkRes, framesRes] = await Promise.allSettled([
          getLink(),
          getFrames({ limit: 80 }),
        ]);
        if (!mountedRef.current) return;

        if (linkRes.status === 'fulfilled') {
          setLinkRaw(linkRes.value);
          setErrorMsg(null);
        } else {
          const reason = linkRes.reason;
          setErrorMsg(
            reason instanceof ApiError
              ? reason.detail
              : 'Impossibile leggere lo stato del collegamento da mpptd.',
          );
        }

        if (framesRes.status === 'fulfilled') {
          setFrames(framesRes.value.frames ?? []);
          setFramesError(null);
        } else {
          const reason = framesRes.reason;
          setFramesError(
            reason instanceof ApiError
              ? reason.detail
              : 'Impossibile leggere l’anello dei frame RS485.',
          );
        }

        setLastFetchedSec(Math.floor(Date.now() / 1000));

        if (!globalMeta) {
          getMeta()
            .then((m) => {
              if (mountedRef.current) setFallbackMeta(m);
            })
            .catch(() => {
              // Meta opzionale
            });
        }

        if (caps.deviceInfoSupported && !opts?.silent) {
          void loadDeviceInfo();
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorMsg(
          err instanceof ApiError
            ? err.detail
            : 'Errore imprevisto durante la lettura della diagnostica.',
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [scenario, globalMeta, loadDeviceInfo],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Sincronizzazione silenziosa su cambio stato link via SSE
  const prevLinkStatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isRealBackend) return;
    if (prevLinkStatusRef.current === undefined) {
      prevLinkStatusRef.current = liveLinkStatus;
      return;
    }
    if (liveLinkStatus && liveLinkStatus !== prevLinkStatusRef.current) {
      prevLinkStatusRef.current = liveLinkStatus;
      void loadAll({ silent: true });
    }
  }, [isRealBackend, liveLinkStatus, loadAll]);

  // Auto-refresh opzionale ogni 3s (solo a pagina visibile e backend reale)
  useEffect(() => {
    if (!autoRefresh || !isRealBackend) return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void loadAll({ silent: true });
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [autoRefresh, isRealBackend, loadAll]);

  const normalizedLink = useMemo(() => {
    const base = normalizeLinkData(linkRaw);
    if (liveLinkStatus && linkRaw) {
      return {
        ...base,
        status: liveLinkStatus || base.status,
        identityOk:
          typeof liveIdentityOk === 'boolean' ? liveIdentityOk : base.identityOk,
      };
    }
    if (liveLinkStatus && !linkRaw) {
      return {
        ...base,
        status: liveLinkStatus || base.status,
        identityOk: Boolean(liveIdentityOk),
      };
    }
    return base;
  }, [linkRaw, liveLinkStatus, liveIdentityOk]);

  const handleConfirmIdentity = useCallback(async () => {
    if (!capabilities.identityConfirmSupported || confirmingIdentity) return;
    setConfirmingIdentity(true);
    setIdentityError(null);
    setIdentityFeedback(null);
    try {
      const res = await confirmLinkIdentity();
      if (!mountedRef.current) return;
      setIdentityFeedback(
        res.identity_ok
          ? 'Identità confermata: controllo ripristinato.'
          : 'Conferma inviata: verifica in corso al prossimo ciclo RS485.',
      );
      await Promise.all([loadAll({ silent: true }), refreshState()]);
    } catch (err) {
      if (!mountedRef.current) return;
      setIdentityError(
        err instanceof ApiError ? err.detail : 'Conferma identità non riuscita.',
      );
    } finally {
      if (mountedRef.current) {
        setConfirmingIdentity(false);
      }
    }
  }, [capabilities.identityConfirmSupported, confirmingIdentity, loadAll]);

  const handleRefreshDeviceInfo = useCallback(async () => {
    if (!capabilities.deviceInfoSupported || !capabilities.deviceInfoRefreshSupported) return;
    setDeviceInfoRefreshing(true);
    setDeviceInfoError(null);
    try {
      await refreshDeviceInfo();
      window.setTimeout(() => {
        if (mountedRef.current) {
          void loadDeviceInfo();
        }
      }, 1500);
    } catch (err) {
      if (!mountedRef.current) return;
      setDeviceInfoError(
        err instanceof ApiError ? err.detail : 'Richiesta rilettura B1 rifiutata.',
      );
    } finally {
      if (mountedRef.current) {
        setDeviceInfoRefreshing(false);
      }
    }
  }, [capabilities.deviceInfoSupported, capabilities.deviceInfoRefreshSupported, loadDeviceInfo]);

  const handleCopyToRaw = useCallback((bytes: string[]) => {
    if (bytes.length !== 8) return;
    rawSeqRef.current += 1;
    setExternalRawLoad({ seq: rawSeqRef.current, bytes });
  }, []);

  const handleAfterRawPlan = useCallback(() => {
    if (!isRealBackend) return;
    void loadAll({ silent: true });
    window.setTimeout(() => {
      if (mountedRef.current) {
        void loadAll({ silent: true });
      }
    }, 1200);
  }, [isRealBackend, loadAll]);

  if (loading && !linkRaw && frames.length === 0) {
    return (
      <div class={styles.page}>
        <div class={styles.statePanel}>
          <div class={styles.pulseMark} />
          <div class="label-tech">DIAGNOSTICA COLLEGAMENTO · LETTURA TELEMETRIA E BUS RS485…</div>
        </div>
      </div>
    );
  }

  if (errorMsg && !linkRaw) {
    return (
      <div class={styles.page}>
        <div class={`${styles.statePanel} ${styles.statePanelError}`}>
          <span class="label-tech">DIAGNOSTICA NON DISPONIBILE</span>
          <h1 class={styles.stateTitle}>Errore lettura collegamento</h1>
          <p class={styles.stateCopy}>{errorMsg}</p>
          <button
            type="button"
            class={styles.actionBtn}
            onClick={() => void loadAll()}
          >
            Riprova
          </button>
        </div>

        {admin && (
          <RawConsole
            isAdmin={admin}
            role={role}
            linkStatus={normalizedLink.status}
            externalLoad={externalRawLoad}
            onPlanApplied={handleAfterRawPlan}
          />
        )}
      </div>
    );
  }

  return (
    <div class={styles.page}>
      {offline && (
        <div class={`${styles.noticeStrip} ${styles.noticeWarn}`}>
          <span class="mono">MODALITÀ CACHE OFFLINE · I CONTATORI POTREBBERO NON ESSERE AGGIORNATI</span>
        </div>
      )}

      {errorMsg && linkRaw && (
        <div class={`${styles.noticeStrip} ${styles.noticeDanger}`}>
          <span class="mono">AGGIORNAMENTO LINK FALLITO: {errorMsg}</span>
        </div>
      )}

      <LinkSimMonitor
        data={normalizedLink}
        meta={meta}
        capabilities={capabilities}
        deviceInfo={deviceInfo}
        deviceInfoLoading={deviceInfoLoading}
        deviceInfoError={deviceInfoError}
        deviceInfoRefreshing={deviceInfoRefreshing}
        confirmingIdentity={confirmingIdentity}
        identityError={identityError}
        identityFeedback={identityFeedback}
        isAdmin={admin}
        isOperator={operator}
        reduceMotion={reduceMotion}
        stale={stale}
        lastError={liveLastError}
        refreshing={refreshing}
        onRefresh={() => void loadAll({ silent: true })}
        onConfirmIdentity={() => void handleConfirmIdentity()}
        onRefreshDeviceInfo={() => void handleRefreshDeviceInfo()}
      />

      <FrameAnalyzer
        frames={frames}
        tz={tz}
        loading={loading}
        refreshing={refreshing}
        error={framesError}
        lastFetchedSec={lastFetchedSec}
        autoRefresh={autoRefresh}
        canSendToRaw={admin}
        stale={stale}
        onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
        onRefresh={() => void loadAll({ silent: true })}
        onCopyToRaw={admin ? handleCopyToRaw : undefined}
      />

      <RawConsole
        isAdmin={admin}
        role={role}
        linkStatus={normalizedLink.status}
        externalLoad={externalRawLoad}
        onPlanApplied={handleAfterRawPlan}
      />
    </div>
  );
}
