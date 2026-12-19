import { fmtAge, fmtTime } from '@/core/format';
import {
  PRIORITY_META,
  type AlertPriority,
  type NormalizedAlert,
} from './alertsData';
import styles from './AlertsSection.module.css';

interface RadarHeaderProps {
  alerts: NormalizedAlert[];
  highestPriority: AlertPriority | null;
  loading: boolean;
  errorMsg: string | null;
  stale: boolean;
  offlineCache: boolean;
  sampleAge: number | null;
  linkStatus: string;
  lastCheckedAt: number | null;
  refreshing: boolean;
  reduceMotion: boolean;
  onRefresh: () => void;
}

export function RadarHeader({
  alerts,
  highestPriority,
  loading,
  errorMsg,
  stale,
  offlineCache,
  sampleAge,
  linkStatus,
  lastCheckedAt,
  refreshing,
  reduceMotion,
  onRefresh,
}: RadarHeaderProps) {
  const activeAlerts = alerts.filter((a) => a.state !== 'resolved');
  const openOnlyCount = alerts.filter((a) => a.state === 'open').length;
  const ackedCount = alerts.filter((a) => a.state === 'acked').length;
  const resolvedCount = alerts.filter((a) => a.state === 'resolved').length;
  const totalSuppressed = alerts.reduce((acc, a) => acc + a.suppressed, 0);

  let radarToneColor = 'var(--energy-float)';
  let radarMode: 'nominal' | 'alarm' | 'stale' | 'error' | 'loading' = 'nominal';
  let statusHeading = 'Sistema nominale · nessuna anomalia attiva';
  let statusSub = 'Il monitoraggio incidenti è attivo e in attesa di eventi dal regolatore e dalle regole.';

  if (loading && alerts.length === 0) {
    radarMode = 'loading';
    radarToneColor = 'var(--ink-secondary)';
    statusHeading = 'Scansione feed radar in corso…';
    statusSub = 'Allineamento con lo storico episodi e lo stato live di mpptd.';
  } else if (errorMsg && alerts.length === 0) {
    radarMode = 'error';
    radarToneColor = 'var(--risk-critical)';
    statusHeading = 'Feed radar non raggiungibile';
    statusSub = errorMsg;
  } else if (activeAlerts.length > 0 && highestPriority) {
    radarMode = 'alarm';
    const meta = PRIORITY_META[highestPriority];
    radarToneColor = meta.colorVar;
    statusHeading =
      activeAlerts.length === 1
        ? `1 incidente attivo · priorità ${meta.label.toLowerCase()}`
        : `${activeAlerts.length} incidenti attivi · picco ${meta.label.toLowerCase()}`;
    statusSub =
      ackedCount > 0
        ? `${openOnlyCount} da verificare, ${ackedCount} presi in carico.`
        : 'Verifica la barra laterale di severità e l’eventuale blocco ripetizioni.';
  } else if (stale || offlineCache) {
    radarMode = 'stale';
    radarToneColor = 'var(--risk-caution)';
    statusHeading = offlineCache ? 'Ultima lettura da cache offline' : 'Collegamento al sito non fresco';
    statusSub =
      sampleAge !== null
        ? `Ultimo campione ricevuto ${fmtAge(sampleAge)} (stato link: ${linkStatus}).`
        : `Stato collegamento: ${linkStatus}. I nuovi avvisi potrebbero tardare.`;
  } else if (resolvedCount > 0) {
    statusHeading = 'Nessun incidente attivo — sistema nominale';
    statusSub = `Storico recente: ${resolvedCount} ${resolvedCount === 1 ? 'episodio rientrato' : 'episodi rientrati'}.`;
  }

  const animateRadar = !reduceMotion && (radarMode === 'nominal' || radarMode === 'alarm' || radarMode === 'loading');

  return (
    <header
      class={`${styles.radarHeader} ${stale || offlineCache ? styles.radarHeaderStale : ''} ${reduceMotion ? styles.noMotion : ''}`}
      style={{ '--radar-tone': radarToneColor } as Record<string, string>}
    >
      <div class={styles.radarMain}>
        <div class={styles.radarScopeWrap} aria-hidden="true">
          <div class={styles.radarScope}>
            <svg viewBox="0 0 96 96" class={styles.radarSvg}>
              <circle cx="48" cy="48" r="44" class={styles.radarRingOuter} />
              <circle cx="48" cy="48" r="30" class={styles.radarRingInner} />
              <circle cx="48" cy="48" r="16" class={styles.radarRingInner} />
              <line x1="48" y1="2" x2="48" y2="94" class={styles.radarAxis} />
              <line x1="2" y1="48" x2="94" y2="48" class={styles.radarAxis} />
            </svg>
            {animateRadar && (
              <div
                class={`${styles.radarSweep} ${radarMode === 'alarm' ? styles.radarSweepFast : ''}`}
              >
                <div class={styles.radarBeam} />
              </div>
            )}
            {radarMode === 'alarm' && animateRadar && <div class={styles.radarPulseRing} />}
            <span class={styles.radarCoreDot} />
          </div>
          <span class={`${styles.radarStateCode} mono`}>
            {radarMode === 'alarm'
              ? 'ALLERTA'
              : radarMode === 'stale'
                ? 'DATATO'
                : radarMode === 'error'
                  ? 'ERRORE'
                  : radarMode === 'loading'
                    ? 'SYNC'
                    : 'NOMINALE'}
          </span>
        </div>

        <div class={styles.radarActionWrap}>
          <button
            type="button"
            class={styles.refreshBtn}
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Aggiorna avvisi e stato"
          >
            <span class={refreshing && !reduceMotion ? styles.spinGlyph : undefined}>↻</span>
            <span>{refreshing ? 'Aggiorno…' : 'Aggiorna'}</span>
          </button>
        </div>

        <div class={styles.radarInfo}>
          <div class="label-tech">AVVISI E NOTIFICHE · RADAR INCIDENTI</div>
          <h1 class={styles.pageTitle}>{statusHeading}</h1>
          <p class={styles.radarSub}>{statusSub}</p>

          <dl class={styles.radarMetrics}>
            <div class={styles.metricCell}>
              <dt class="label-tech">Aperti</dt>
              <dd
                class={`${styles.metricVal} tnum`}
                style={activeAlerts.length > 0 ? { color: radarToneColor } : undefined}
              >
                {activeAlerts.length}
              </dd>
            </div>
            <div class={styles.metricCell}>
              <dt class="label-tech">Rientrati</dt>
              <dd class={`${styles.metricVal} tnum`}>{resolvedCount}</dd>
            </div>
            <div class={styles.metricCell}>
              <dt class="label-tech">Soppressi</dt>
              <dd
                class={`${styles.metricVal} tnum`}
                style={totalSuppressed > 0 ? { color: 'var(--risk-caution)' } : undefined}
              >
                {totalSuppressed}
              </dd>
            </div>
            <div class={styles.metricCell}>
              <dt class="label-tech">Controllo</dt>
              <dd class={`${styles.metricVal} tnum`}>
                {lastCheckedAt ? fmtTime(lastCheckedAt) : '—'}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {(stale || offlineCache) && (
        <div class={styles.staleBanner} role="status">
          <span class={styles.staleDot} />
          <span>
            {offlineCache
              ? 'Dati caricati da memoria offline: possibili ritardi sugli episodi recenti.'
              : `Telemetria non aggiornata (${sampleAge !== null ? fmtAge(sampleAge) : linkStatus}): verificare il collegamento Elfin/SIM.`}
          </span>
        </div>
      )}

      {errorMsg && alerts.length > 0 && (
        <div class={styles.inlineWarnBanner} role="status">
          <span>Ultimo aggiornamento elenco completo non riuscito ({errorMsg}). Visualizzazione da stato live.</span>
        </div>
      )}
    </header>
  );
}
