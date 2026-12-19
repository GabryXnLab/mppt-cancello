import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, getEnergy, getHistoryDays } from '@/core/api/client';
import type { DaySummary, EnergyResponse, SettingsValuesDecoded } from '@/core/api/types';
import { fmtAge } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { shouldReduceMotion } from '@/core/pwa/store';
import {
  appState,
  isStale,
  metaInfo,
  refreshState,
  sampleAgeS,
  stateError,
  stateLoading,
} from '@/core/state/store';
import { BatteryHealthMatrix } from './BatteryHealthMatrix';
import { EnergyChronograph } from './EnergyChronograph';
import styles from './HistorySection.module.css';
import { OscilloscopeCanvas, type ExternalRangeRequest } from './OscilloscopeCanvas';
import { formatDayLabelIt, localDayBounds } from './time';

export default function HistorySection() {
  const scenario = getMockScenario();
  const isMockEmpty = scenario === 'empty';
  const isMockLoading = scenario === 'loading';
  const isMockError = scenario === 'error';

  const tz = metaInfo.value?.tz || 'Europe/Rome';
  const settings = appState.value?.settings?.values as SettingsValuesDecoded | undefined;
  const cutoffV = typeof settings?.cutoff_cv === 'number' ? settings.cutoff_cv / 100 : null;
  const stale = isStale.value;
  const age = sampleAgeS.value;

  const [refreshTick, setRefreshTick] = useState(0);
  const [energyBy, setEnergyBy] = useState<'day' | 'month' | 'year'>('day');

  const [days, setDays] = useState<DaySummary[]>([]);
  const [daysLoading, setDaysLoading] = useState(true);
  const [daysError, setDaysError] = useState<string | null>(null);

  const [energyData, setEnergyData] = useState<EnergyResponse | null>(null);
  const [energyLoading, setEnergyLoading] = useState(true);
  const [energyError, setEnergyError] = useState<string | null>(null);

  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [externalRange, setExternalRange] = useState<ExternalRangeRequest | null>(null);
  const seqRef = useRef(0);
  const scopeTopRef = useRef<HTMLDivElement | null>(null);

  // Carica riepilogo giorni (/history/days)
  useEffect(() => {
    if (isMockEmpty) {
      setDays([]);
      setDaysLoading(false);
      setDaysError(null);
      return;
    }
    if (isMockLoading) {
      setDaysLoading(true);
      setDaysError(null);
      return;
    }
    if (isMockError) {
      setDaysLoading(false);
      setDaysError('Server non raggiungibile (503).');
      return;
    }

    let cancelled = false;
    setDaysLoading(true);
    setDaysError(null);
    getHistoryDays()
      .then((res) => {
        if (cancelled) return;
        setDays(res.days ?? []);
        setDaysLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setDaysError(err instanceof ApiError ? err.detail : 'Errore lettura giornate.');
        setDaysLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshTick, isMockEmpty, isMockLoading, isMockError]);

  // Carica energia aggregata (/energy?by=...)
  useEffect(() => {
    if (isMockEmpty) {
      setEnergyData(null);
      setEnergyLoading(false);
      setEnergyError(null);
      return;
    }
    if (isMockLoading) {
      setEnergyLoading(true);
      setEnergyError(null);
      return;
    }
    if (isMockError) {
      setEnergyLoading(false);
      setEnergyError('Server non raggiungibile (503).');
      return;
    }

    let cancelled = false;
    setEnergyLoading(true);
    setEnergyError(null);
    getEnergy({ by: energyBy })
      .then((res) => {
        if (cancelled) return;
        setEnergyData(res);
        setEnergyLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setEnergyError(err instanceof ApiError ? err.detail : 'Errore lettura energia.');
        setEnergyLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [energyBy, refreshTick, isMockEmpty, isMockLoading, isMockError]);

  const handleRefreshAll = useCallback(() => {
    void refreshState();
    setRefreshTick((t) => t + 1);
  }, []);

  const handleSelectDay = useCallback(
    (dateStr: string) => {
      const bounds = localDayBounds(dateStr, tz);
      if (!bounds) return;
      seqRef.current += 1;
      setSelectedDay(dateStr);
      setExternalRange({
        key: seqRef.current,
        from: bounds[0],
        to: bounds[1],
        label: formatDayLabelIt(dateStr),
      });
      scopeTopRef.current?.scrollIntoView({
        behavior: shouldReduceMotion.value ? 'auto' : 'smooth',
        block: 'start',
      });
    },
    [tz],
  );

  const handleClearExternalRange = useCallback(() => {
    setSelectedDay(null);
    setExternalRange(null);
  }, []);

  if (isMockLoading || (stateLoading.value && !appState.value)) {
    return (
      <section class={styles.section} aria-label="Storico ed energia">
        <header class={styles.header}>
          <div class={styles.headerTitleGroup}>
            <span class="label-tech">STORICO ED ENERGIA · TELEMETRIA ARCHIVIO</span>
            <h1 class={styles.title}>Oscilloscopio e cronografo solare</h1>
          </div>
        </header>
        <div class={styles.emptyPanel} role="status">
          <span class="label-tech">INIZIALIZZAZIONE STRUMENTI…</span>
          {!shouldReduceMotion.value && (
            <div class={styles.loadingBar}>
              <div class={styles.loadingRunner} />
            </div>
          )}
          <p class={styles.emptyDesc}>Caricamento dello stato del regolatore e delle serie storiche.</p>
        </div>
      </section>
    );
  }

  if (isMockError || (stateError.value && !appState.value)) {
    return (
      <section class={styles.section} aria-label="Storico ed energia">
        <header class={styles.header}>
          <div class={styles.headerTitleGroup}>
            <span class="label-tech">STORICO ED ENERGIA · ERRORE</span>
            <h1 class={styles.title}>Oscilloscopio e cronografo solare</h1>
          </div>
        </header>
        <div class={styles.errorBox} role="alert">
          <div>
            <strong>Impossibile caricare lo storico</strong>
            <div>{stateError.value || 'Servizio di telemetria non raggiungibile.'}</div>
          </div>
          <button type="button" class={styles.refreshBtn} onClick={handleRefreshAll}>
            Riprova
          </button>
        </div>
      </section>
    );
  }

  return (
    <section class={`${styles.section} ${stale ? styles.staleSection : ''}`} aria-label="Storico ed energia">
      <header class={styles.header}>
        <div class={styles.headerTitleGroup}>
          <span class="label-tech">STORICO ED ENERGIA · FUSO {tz.toUpperCase()}</span>
          <h1 class={styles.title}>Oscilloscopio e cronografo solare</h1>
        </div>
        <div class={styles.headerMeta}>
          <button type="button" class={styles.refreshBtn} onClick={handleRefreshAll}>
            <span>Aggiorna archivio</span>
          </button>
        </div>
      </header>

      {stale && !isMockEmpty && (
        <div class={styles.staleBanner} role="status">
          <span>
            Collegamento live non fresco ({age !== null ? fmtAge(age) : 'dato non recente'}): le
            tracce storiche mostrano i campioni già salvati sul server.
          </span>
        </div>
      )}

      {/* Strumento 1: Oscilloscopio Canvas 2D multi-traccia */}
      <div ref={scopeTopRef} style={{ scrollMarginTop: '56px' }}>
        <OscilloscopeCanvas
          tz={tz}
          cutoffV={cutoffV}
          refreshTick={refreshTick}
          externalRange={externalRange}
          onClearExternalRange={handleClearExternalRange}
          isMockEmpty={isMockEmpty}
          isMockLoading={isMockLoading}
          isMockError={isMockError}
        />
      </div>

      {/* Strumento 2: Energia e Racconto della Giornata Solare */}
      <EnergyChronograph
        tz={tz}
        energyBy={energyBy}
        onEnergyByChange={setEnergyBy}
        energyData={energyData}
        energyLoading={energyLoading}
        energyError={energyError}
        days={days}
        daysLoading={daysLoading}
        daysError={daysError}
        selectedDay={selectedDay}
        onSelectDay={handleSelectDay}
        isMockEmpty={isMockEmpty}
      />

      {/* Strumento 3: Salute della Batteria */}
      <BatteryHealthMatrix
        days={days}
        settings={settings}
        isMockEmpty={isMockEmpty}
        onSelectDay={handleSelectDay}
      />
    </section>
  );
}
