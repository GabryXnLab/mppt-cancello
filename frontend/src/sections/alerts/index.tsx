import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ackAlert,
  ApiError,
  getAlerts,
  getNotifyChannels,
  putNotifyChannels,
  testNotify,
} from '@/core/api/client';
import type { NotifyChannelConfig, Schemas } from '@/core/api/types';
import { currentRole, isAdmin, isOperator } from '@/core/auth/store';
import { getMockScenario } from '@/core/mock/scenarios';
import { shouldReduceMotion } from '@/core/pwa/store';
import {
  appState,
  fromOfflineCache,
  isStale,
  nowSec,
  refreshState,
  sampleAgeS,
} from '@/core/state/store';
import {
  getAlertApiCapabilities,
  highestActivePriority,
  mergeAlerts,
  type AlertApiCapabilities,
  type AlertPriorityFilter,
  type AlertStatusFilter,
  type NormalizedAlert,
} from './alertsData';
import styles from './AlertsSection.module.css';
import { ChannelsBoard } from './ChannelsBoard';
import { IncidentFeed } from './IncidentFeed';
import { RadarHeader } from './RadarHeader';

export default function AlertsSection() {
  const scenario = getMockScenario();
  const isRealBackend = scenario === null || scenario === 'admin';

  const st = appState.value;
  const liveRawAlerts = st?.alerts;
  const stale = isStale.value;
  const offline = fromOfflineCache.value;
  const age = sampleAgeS.value;
  const linkStatus = st?.link.status ?? 'offline';
  const nowUnix = nowSec.value;
  const reduceMotion = shouldReduceMotion.value;
  const admin = isAdmin.value;
  const operator = isOperator.value;
  const role = currentRole.value;

  const [capabilities, setCapabilities] = useState<AlertApiCapabilities>({
    ackSupported: false,
    channelsSupported: false,
    probed: false,
  });

  const [apiAlerts, setApiAlerts] = useState<Schemas['Alert'][]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);

  const [statusFilter, setStatusFilter] = useState<AlertStatusFilter>('all');
  const [priorityFilter, setPriorityFilter] = useState<AlertPriorityFilter>('all');

  const [ackBusyId, setAckBusyId] = useState<number | null>(null);
  const [ackErrorById, setAckErrorById] = useState<Record<string, string>>({});

  // Stato Plancia Ping Canali
  const [pingBusy, setPingBusy] = useState<boolean>(false);
  const [pingPulseKey, setPingPulseKey] = useState<number>(0);
  const [pingResult, setPingResult] = useState<Schemas['NotifyTest'] | null>(null);
  const [pingAt, setPingAt] = useState<number | null>(null);
  const [pingNotice, setPingNotice] = useState<string | null>(null);
  const [pingError, setPingError] = useState<string | null>(null);

  // Stato Canali configurabili (be-79)
  const [channelsLoading, setChannelsLoading] = useState<boolean>(false);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [channelDrafts, setChannelDrafts] = useState<NotifyChannelConfig[]>([]);
  const [channelsDirty, setChannelsDirty] = useState<boolean>(false);
  const [channelsSaving, setChannelsSaving] = useState<boolean>(false);
  const [channelsSavedMsg, setChannelsSavedMsg] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadChannelsIfSupported = useCallback(async (caps: AlertApiCapabilities) => {
    if (!caps.channelsSupported) return;
    setChannelsLoading(true);
    setChannelsError(null);
    try {
      const res = await getNotifyChannels();
      if (!mountedRef.current) return;
      setChannelDrafts(res.channels ?? []);
      setChannelsDirty(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setChannelsError(
        err instanceof ApiError
          ? err.detail
          : 'Impossibile leggere la configurazione dei canali.',
      );
    } finally {
      if (mountedRef.current) {
        setChannelsLoading(false);
      }
    }
  }, []);

  const loadAlerts = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (scenario === 'loading') {
        setLoading(true);
        setErrorMsg(null);
        return;
      }
      if (scenario === 'error') {
        setApiAlerts([]);
        setLoading(false);
        setRefreshing(false);
        setErrorMsg('Servizio avvisi non raggiungibile (503).');
        return;
      }
      if (scenario === 'empty' || scenario === 'stale' || scenario === 'offline' || scenario === 'alarm') {
        setApiAlerts([]);
        setLoading(false);
        setRefreshing(false);
        setErrorMsg(null);
        setLastCheckedAt(Math.floor(Date.now() / 1000));
        return;
      }

      if (!opts?.silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setErrorMsg(null);

      try {
        const [caps, alertsRes] = await Promise.all([
          getAlertApiCapabilities(),
          getAlerts(),
        ]);
        if (!mountedRef.current) return;
        setCapabilities(caps);
        setApiAlerts(alertsRes.alerts ?? []);
        setLastCheckedAt(Math.floor(Date.now() / 1000));
        if (caps.channelsSupported) {
          void loadChannelsIfSupported(caps);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorMsg(
          err instanceof ApiError
            ? err.detail
            : 'Impossibile caricare il feed incidenti da mpptd.',
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [scenario, loadChannelsIfSupported],
  );

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  // Quando arrivano aggiornamenti live su appState.alerts (es. evento SSE `alert`), sincronizza GET /alerts
  const liveSignature = useMemo(() => {
    if (!liveRawAlerts || liveRawAlerts.length === 0) return '0';
    return liveRawAlerts
      .map((item) => {
        const r = item as Record<string, unknown>;
        return `${String(r.id ?? '')}:${String(r.key ?? '')}:${String(r.state ?? '')}:${String(r.repeats ?? '')}`;
      })
      .join('|');
  }, [liveRawAlerts]);

  const prevLiveSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevLiveSigRef.current === null) {
      prevLiveSigRef.current = liveSignature;
      return;
    }
    if (prevLiveSigRef.current !== liveSignature) {
      prevLiveSigRef.current = liveSignature;
      if (isRealBackend) {
        void loadAlerts({ silent: true });
      }
    }
  }, [liveSignature, isRealBackend, loadAlerts]);

  const mergedAlerts = useMemo(
    () => (scenario === 'empty' ? [] : mergeAlerts(apiAlerts, liveRawAlerts)),
    [scenario, apiAlerts, liveRawAlerts],
  );

  const peakPriority = useMemo(() => highestActivePriority(mergedAlerts), [mergedAlerts]);

  const handleRefresh = useCallback(() => {
    if (!isRealBackend) {
      void loadAlerts({ silent: true });
      return;
    }
    setRefreshing(true);
    void Promise.all([refreshState(), loadAlerts({ silent: true })]).finally(() => {
      if (mountedRef.current) setRefreshing(false);
    });
  }, [isRealBackend, loadAlerts]);

  const handleAckAlert = useCallback(
    async (alert: NormalizedAlert) => {
      if (!operator || !capabilities.ackSupported || alert.id === null || ackBusyId !== null) {
        return;
      }
      setAckBusyId(alert.id);
      setAckErrorById((prev) => {
        if (!prev[alert.uid]) return prev;
        const next = { ...prev };
        delete next[alert.uid];
        return next;
      });
      try {
        const updated = await ackAlert(alert.id);
        if (!mountedRef.current) return;
        setApiAlerts((prev) =>
          prev.map((row) => (row.id === updated.id ? updated : row)),
        );
        void Promise.all([refreshState(), loadAlerts({ silent: true })]);
      } catch (err) {
        if (!mountedRef.current) return;
        const msg =
          err instanceof ApiError
            ? err.detail
            : 'Conferma presa in carico non riuscita.';
        setAckErrorById((prev) => ({ ...prev, [alert.uid]: msg }));
      } finally {
        if (mountedRef.current) setAckBusyId(null);
      }
    },
    [operator, capabilities.ackSupported, ackBusyId, loadAlerts],
  );

  const handleSendTest = useCallback(async () => {
    if (!admin || pingBusy) return;
    setPingBusy(true);
    setPingPulseKey((k) => k + 1);
    setPingError(null);
    setPingNotice(null);

    try {
      const res = await testNotify();
      if (!mountedRef.current) return;
      setPingResult(res);
      setPingAt(Math.floor(Date.now() / 1000));
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setPingResult(null);
        setPingNotice(
          err.detail || 'Nessun canale configurato sul server: abilita ntfy o Telegram in mpptd.',
        );
      } else {
        setPingError(
          err instanceof ApiError
            ? err.detail
            : 'Invio del messaggio di prova non riuscito.',
        );
      }
    } finally {
      if (mountedRef.current) setPingBusy(false);
    }
  }, [admin, pingBusy]);

  const handleToggleChannel = useCallback((channel: string, enabled: boolean) => {
    setChannelsSavedMsg(null);
    setChannelsDirty(true);
    setChannelDrafts((prev) =>
      prev.map((c) => (c.channel === channel ? { ...c, enabled } : c)),
    );
  }, []);

  const handleChangeChannelPriority = useCallback(
    (channel: string, min_priority: Schemas['Priority']) => {
      setChannelsSavedMsg(null);
      setChannelsDirty(true);
      setChannelDrafts((prev) =>
        prev.map((c) => (c.channel === channel ? { ...c, min_priority } : c)),
      );
    },
    [],
  );

  const handleSaveChannels = useCallback(async () => {
    if (!admin || !capabilities.channelsSupported || !channelsDirty || channelsSaving) return;
    setChannelsSaving(true);
    setChannelsError(null);
    setChannelsSavedMsg(null);
    try {
      const res = await putNotifyChannels(channelDrafts);
      if (!mountedRef.current) return;
      setChannelDrafts(res.channels ?? channelDrafts);
      setChannelsDirty(false);
      setChannelsSavedMsg('Salvato');
    } catch (err) {
      if (!mountedRef.current) return;
      setChannelsError(
        err instanceof ApiError
          ? err.detail
          : 'Salvataggio configurazione canali non riuscito.',
      );
    } finally {
      if (mountedRef.current) setChannelsSaving(false);
    }
  }, [admin, capabilities.channelsSupported, channelsDirty, channelsSaving, channelDrafts]);

  return (
    <div class={styles.page}>
      <RadarHeader
        alerts={mergedAlerts}
        highestPriority={peakPriority}
        loading={loading}
        errorMsg={errorMsg}
        stale={stale}
        offlineCache={offline}
        sampleAge={age}
        linkStatus={linkStatus}
        lastCheckedAt={lastCheckedAt}
        refreshing={refreshing}
        reduceMotion={reduceMotion}
        onRefresh={handleRefresh}
      />

      <div class={styles.workspaceGrid}>
        <IncidentFeed
          alerts={mergedAlerts}
          loading={loading}
          errorMsg={errorMsg}
          statusFilter={statusFilter}
          priorityFilter={priorityFilter}
          onStatusFilterChange={setStatusFilter}
          onPriorityFilterChange={setPriorityFilter}
          capabilities={capabilities}
          canAck={operator}
          ackBusyId={ackBusyId}
          ackErrorById={ackErrorById}
          onAckAlert={(a) => void handleAckAlert(a)}
          onRetry={handleRefresh}
          nowUnix={nowUnix}
          reduceMotion={reduceMotion}
        />

        <ChannelsBoard
          isAdmin={admin}
          currentRole={role}
          capabilities={capabilities}
          pingBusy={pingBusy}
          pingPulseKey={pingPulseKey}
          pingResult={pingResult}
          pingAt={pingAt}
          pingNotice={pingNotice}
          pingError={pingError}
          onSendTest={() => void handleSendTest()}
          channelsLoading={channelsLoading}
          channelsError={channelsError}
          channelDrafts={channelDrafts}
          channelsDirty={channelsDirty}
          channelsSaving={channelsSaving}
          channelsSavedMsg={channelsSavedMsg}
          onToggleChannel={handleToggleChannel}
          onChangeChannelPriority={handleChangeChannelPriority}
          onSaveChannels={() => void handleSaveChannels()}
          reduceMotion={reduceMotion}
        />
      </div>
    </div>
  );
}
