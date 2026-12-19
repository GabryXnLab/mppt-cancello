import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, getHistoryDays, getTimedActions, refreshSettings } from '@/core/api/client';
import type { DaySummary, SettingsValuesDecoded, TimedAction } from '@/core/api/types';
import { isOperator } from '@/core/auth/store';
import {
  fmtAge,
  fmtDuration,
  fmtTemp,
  fmtTime,
  fmtV,
  fmtW,
  fmtWh,
  fmtA,
  phaseColorVar,
  phaseLabel,
} from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { openPlanFromSteps } from '@/core/plan/engine';
import { browserOffline, shouldReduceMotion } from '@/core/pwa/store';
import { navigate } from '@/core/router';
import { activeAlarms, isChargeBlocked, isLoadOn } from '@/core/state/bits';
import {
  appState,
  cachedAtTs,
  fromOfflineCache,
  isStale,
  liveEnabled,
  nowSec,
  refreshState,
  sampleAgeS,
  setLiveMode,
  stateError,
  stateLoading,
  streamLabel,
  subscribeActionEvents,
} from '@/core/state/store';
import { BitMatrixPanel } from './BitMatrixPanel';
import { CutoffRuler } from './CutoffRuler';
import { EnergyCanvas } from './EnergyCanvas';
import styles from './now.module.css';

interface ParsedAlert {
  id: string;
  title: string;
  body: string;
  priority: string;
  state: string;
  repeats?: number;
}

interface NightMinState {
  loading: boolean;
  value: number | null;
  date: string | null;
}

interface TimedState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  items: TimedAction[];
}

// Cache di sessione per evitare 404 ripetuti finché be-77 non espone /api/v1/timed
let cachedTimedRouteAvailable: boolean | null = null;

async function detectTimedEndpoint(): Promise<boolean> {
  if (cachedTimedRouteAvailable !== null) return cachedTimedRouteAvailable;
  try {
    const res = await fetch('/api/v1/openapi.json');
    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('json')) {
        const text = await res.text();
        cachedTimedRouteAvailable = text.includes('"/api/v1/timed"');
        return cachedTimedRouteAvailable;
      }
    }
  } catch {
    // Se openapi.json non è raggiungibile o non è mockato, lascia provare getTimedActions()
  }
  return true;
}

function parseAlerts(raw: Array<Record<string, unknown>> | undefined | null): ParsedAlert[] {
  if (!raw || raw.length === 0) return [];
  const out: ParsedAlert[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const state = typeof item.state === 'string' ? item.state : 'open';
    if (state === 'resolved') continue;
    const title = typeof item.title === 'string' ? item.title : 'Avviso attivo';
    const body = typeof item.body === 'string' ? item.body : '';
    const priority = typeof item.priority === 'string' ? item.priority : 'default';
    const id = item.id != null ? String(item.id) : `alert-${i}`;
    const repeats = typeof item.repeats === 'number' ? item.repeats : undefined;
    out.push({ id, title, body, priority, state, repeats });
  }
  return out;
}

function priorityLabel(p: string): string {
  switch (p) {
    case 'urgent':
      return 'URGENTE';
    case 'high':
      return 'ALTA';
    case 'low':
      return 'BASSA';
    default:
      return 'MEDIA';
  }
}

function timedActionLabel(key: string): string {
  switch (key) {
    case 'block_charge':
      return 'Blocco carica a tempo';
    case 'load_off':
      return 'Spegnimento uscita LOAD a tempo';
    case 'allow_charge':
      return 'Ripristino carica';
    case 'load_on':
      return 'Riaccensione LOAD';
    default:
      return key;
  }
}

function linkLabel(status: string | undefined, offline: boolean): string {
  if (offline) return 'Offline (cache locale)';
  switch (status) {
    case 'online':
      return 'Online';
    case 'silent':
      return 'Regolatore muto';
    case 'offline':
      return 'Collegamento giù';
    default:
      return status || 'Sconosciuto';
  }
}

export default function NowSection() {
  const st = appState.value;
  const sample = st?.sample ?? null;
  const derived = st?.derived ?? null;
  const settingsValues = (st?.settings?.values ?? null) as SettingsValuesDecoded | null;

  const loading = stateLoading.value;
  const errMsg = stateError.value;
  const stale = isStale.value;
  const ageS = sampleAgeS.value;
  const offline = fromOfflineCache.value || browserOffline.value;
  const live = liveEnabled.value;
  const operator = isOperator.value;
  const reduceMotion = shouldReduceMotion.value;
  const clockNow = nowSec.value;

  const [nightMin, setNightMin] = useState<NightMinState>({
    loading: false,
    value: null,
    date: null,
  });

  const [timed, setTimed] = useState<TimedState>({
    status: 'idle',
    items: [],
  });

  const [refreshSettingsBusy, setRefreshSettingsBusy] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadNightMin = useCallback(async () => {
    const scenario = getMockScenario();
    if (scenario === 'loading' || scenario === 'error' || scenario === 'empty' || scenario === 'offline') {
      return;
    }
    setNightMin((prev) => ({ ...prev, loading: true }));
    try {
      const res = await getHistoryDays();
      if (!mountedRef.current) return;
      const sorted = [...(res.days || [])].sort((a, b) => b.date.localeCompare(a.date));
      const found: DaySummary | undefined = sorted.find(
        (d) => typeof d.night_min_v === 'number' && Number.isFinite(d.night_min_v),
      );
      setNightMin({
        loading: false,
        value: found?.night_min_v ?? null,
        date: found?.date ?? null,
      });
    } catch {
      if (!mountedRef.current) return;
      setNightMin((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  const loadTimed = useCallback(async (forceProbe = false) => {
    const currentState = appState.value as (typeof st & { timed?: TimedAction[] }) | null;
    if (currentState && Array.isArray(currentState.timed)) {
      setTimed({ status: 'ready', items: currentState.timed });
      return;
    }
    const scenario = getMockScenario();
    if (scenario === 'loading' || scenario === 'error' || scenario === 'empty' || scenario === 'offline') {
      setTimed({ status: 'unavailable', items: [] });
      return;
    }

    if (!forceProbe) {
      const supported = await detectTimedEndpoint();
      if (!mountedRef.current) return;
      if (!supported) {
        setTimed({ status: 'unavailable', items: [] });
        return;
      }
    }

    setTimed((prev) => ({ ...prev, status: 'loading' }));
    try {
      const res = await getTimedActions();
      if (!mountedRef.current) return;
      cachedTimedRouteAvailable = true;
      setTimed({ status: 'ready', items: res.items || [] });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 404) {
        cachedTimedRouteAvailable = false;
        setTimed({ status: 'unavailable', items: [] });
        return;
      }
      setTimed({ status: 'unavailable', items: [] });
    }
  }, []);

  useEffect(() => {
    void loadNightMin();
    void loadTimed(false);
    const unsub = subscribeActionEvents(() => {
      void loadTimed(false);
    });
    return () => unsub();
  }, [loadNightMin, loadTimed]);

  // Se /state porta timed[] (be-77) manteniamo sincronizzato il pannello
  const stateTimed = (st as (typeof st & { timed?: TimedAction[] }) | null)?.timed;
  useEffect(() => {
    if (Array.isArray(stateTimed)) {
      setTimed({ status: 'ready', items: stateTimed });
    }
  }, [stateTimed]);

  const handleRefreshSettings = async () => {
    if (!operator || refreshSettingsBusy) return;
    setRefreshSettingsBusy(true);
    setSettingsFeedback(null);
    try {
      const res = await refreshSettings();
      await refreshState();
      if (!mountedRef.current) return;
      setSettingsFeedback({
        text: res.requested
          ? 'Richiesta rilettura inviata al regolatore: i valori si aggiornano al prossimo giro.'
          : 'Rilettura non accodata dal poller.',
        isError: !res.requested,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const detail = err instanceof ApiError ? err.detail : 'Impossibile rileggere le impostazioni.';
      setSettingsFeedback({ text: detail, isError: true });
    } finally {
      if (mountedRef.current) setRefreshSettingsBusy(false);
    }
  };

  // --- Stato caricamento iniziale ---
  if (loading && !st) {
    return (
      <section class={styles.page} aria-busy="true">
        <div class={styles.statePanel}>
          <span class="label-tech">ADESSO · TELEMETRIA IN TEMPO REALE</span>
          <h1 class={styles.stateTitle}>Acquisizione dal regolatore MPPT…</h1>
          <div class={styles.skeletonPulse} />
          <p class={styles.stateDesc}>
            Lettura di tensioni, stato della carica, soglie di stacco e collegamento dal nodo del cancello.
          </p>
        </div>
        <div class={styles.skeletonGrid}>
          <div class={styles.skeletonBox}>
            <span class="label-tech">SCENA FOTONICA</span>
            <span class="label-tech">PV → MPPT → BATTERIA → LOAD</span>
          </div>
          <div class={styles.skeletonBox}>
            <span class="label-tech">TELEMETRIA E MARGINE STACCO</span>
            <span class="label-tech">ATTESA PRIMO PACCHETTO</span>
          </div>
        </div>
      </section>
    );
  }

  // --- Stato errore bloccante ---
  if (!st && errMsg) {
    return (
      <section class={styles.page}>
        <div class={`${styles.statePanel} ${styles.bannerOffline}`}>
          <span class="label-tech" style={{ color: 'var(--risk-critical)' }}>
            ADESSO · ERRORE TELEMETRIA
          </span>
          <h1 class={styles.stateTitle}>Impossibile leggere lo stato del cancello</h1>
          <p class={styles.stateDesc}>{errMsg}</p>
          <div>
            <button type="button" class={styles.bannerAction} onClick={() => void refreshState()}>
              Riprova ora
            </button>
          </div>
        </div>
      </section>
    );
  }

  // --- Stato vuoto: nessun campione ---
  if (!sample) {
    return (
      <section class={styles.page}>
        <div class={styles.statePanel}>
          <span class="label-tech">ADESSO · NESSUN CAMPIONE</span>
          <h1 class={styles.stateTitle}>In attesa del primo campione dal regolatore</h1>
          <p class={styles.stateDesc}>
            Collegamento sito: <strong class="mono">{linkLabel(st?.link.status, offline)}</strong>
            {st?.link.identity_ok === false ? ' · Identità Elfin non confermata' : ''}.
            {st?.last_error ? ` Ultimo errore: ${st.last_error}.` : ''}
          </p>
          <div>
            <button type="button" class={styles.bannerAction} onClick={() => void refreshState()}>
              Aggiorna stato
            </button>
          </div>
        </div>
      </section>
    );
  }

  const phase = derived?.phase;
  const phaseColor = phaseColorVar(phase);
  const loadOn = isLoadOn(sample);
  const chargeBlocked = isChargeBlocked(sample);
  const hwAlarms = activeAlarms(sample);
  const openAlerts = parseAlerts(st?.alerts);

  const cutoffV =
    typeof settingsValues?.cutoff_cv === 'number' ? settingsValues.cutoff_cv / 100 : 10.5;
  const floatV =
    typeof settingsValues?.float_cv === 'number' ? settingsValues.float_cv / 100 : 13.8;
  const chargeV =
    typeof settingsValues?.charge_cv === 'number' ? settingsValues.charge_cv / 100 : 14.5;

  const driftS = derived?.clock_drift_s;
  const hasHighDrift = typeof driftS === 'number' && Math.abs(driftS) > 60;

  const cacheAgeS = cachedAtTs.value ? Math.max(0, clockNow - cachedAtTs.value) : null;

  return (
    <section class={styles.page}>
      {/* Fasce sempre visibili ad alto contrasto per stale, offline, allarmi hardware e avvisi */}
      {(stale || errMsg || hwAlarms.length > 0 || openAlerts.length > 0 || st?.last_error) && (
        <div class={styles.bannerStack}>
          {stale && (
            <div
              class={`${styles.banner} ${offline || st?.link.status === 'offline' ? styles.bannerOffline : styles.bannerStale}`}
              role="status"
            >
              <div class={styles.bannerMain}>
                <div
                  class={styles.bannerHead}
                  style={{
                    color:
                      offline || st?.link.status === 'offline'
                        ? 'var(--risk-critical)'
                        : 'var(--risk-caution)',
                  }}
                >
                  <span>{offline ? 'DATI DA CACHE OFFLINE' : 'DATI NON AGGIORNATI (STALE)'}</span>
                  <span>·</span>
                  <span class="tnum">ETÀ: {fmtAge(ageS)}</span>
                  {cacheAgeS !== null && <span class="tnum">· SALVATI {fmtAge(cacheAgeS)}</span>}
                </div>
                <div class={styles.bannerTitle}>
                  {linkLabel(st?.link.status, offline)} — i valori sotto non sono in tempo reale
                </div>
                {st?.last_error && (
                  <div class={styles.bannerDetail}>Ultimo errore collegamento: {st.last_error}</div>
                )}
              </div>
              <button type="button" class={styles.bannerAction} onClick={() => void refreshState()}>
                Ricarica
              </button>
            </div>
          )}

          {!stale && st?.last_error && (
            <div class={`${styles.banner} ${styles.bannerCaution}`}>
              <div class={styles.bannerMain}>
                <div class={styles.bannerHead} style={{ color: 'var(--risk-caution)' }}>
                  ULTIMO ERRORE LINEA
                </div>
                <div class={styles.bannerDetail}>{st.last_error}</div>
              </div>
            </div>
          )}

          {errMsg && (
            <div class={`${styles.banner} ${styles.bannerDanger}`}>
              <div class={styles.bannerMain}>
                <div class={styles.bannerHead} style={{ color: 'var(--risk-danger)' }}>
                  AVVISO AGGIORNAMENTO
                </div>
                <div class={styles.bannerDetail}>{errMsg}</div>
              </div>
              <button type="button" class={styles.bannerAction} onClick={() => void refreshState()}>
                Riprova
              </button>
            </div>
          )}

          {hwAlarms.map((alarm) => (
            <div
              key={`hw-${alarm.bit}`}
              class={`${styles.banner} ${
                alarm.severity === 'critical'
                  ? styles.bannerAlarm
                  : alarm.severity === 'danger'
                    ? styles.bannerDanger
                    : styles.bannerCaution
              }`}
              role="alert"
            >
              <div class={styles.bannerMain}>
                <div
                  class={styles.bannerHead}
                  style={{
                    color:
                      alarm.severity === 'critical'
                        ? 'var(--risk-critical)'
                        : alarm.severity === 'danger'
                          ? 'var(--risk-danger)'
                          : 'var(--risk-caution)',
                  }}
                >
                  ALLARME HARDWARE B3 · BIT {alarm.bit}
                </div>
                <div class={styles.bannerTitle}>{alarm.label}</div>
              </div>
              <button type="button" class={styles.bannerAction} onClick={() => navigate('/diagnostica')}>
                Diagnostica
              </button>
            </div>
          ))}

          {openAlerts.map((alert) => {
            const cls =
              alert.priority === 'urgent'
                ? styles.bannerAlarm
                : alert.priority === 'high'
                  ? styles.bannerDanger
                  : styles.bannerCaution;
            const col =
              alert.priority === 'urgent'
                ? 'var(--risk-critical)'
                : alert.priority === 'high'
                  ? 'var(--risk-danger)'
                  : 'var(--risk-caution)';
            return (
              <div key={alert.id} class={`${styles.banner} ${cls}`} role="alert">
                <div class={styles.bannerMain}>
                  <div class={styles.bannerHead} style={{ color: col }}>
                    <span>AVVISO ATTIVO · PRIORITÀ {priorityLabel(alert.priority)}</span>
                    {alert.repeats && alert.repeats > 1 && (
                      <span class="tnum">· {alert.repeats}×</span>
                    )}
                  </div>
                  <div class={styles.bannerTitle}>{alert.title}</div>
                  {alert.body && <div class={styles.bannerDetail}>{alert.body}</div>}
                </div>
                <button type="button" class={styles.bannerAction} onClick={() => navigate('/avvisi')}>
                  Apri avvisi
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Cockpit asimmetrico: sinistra Monolite Fotonico, destra Telemetria + Righello + Contesto + Azioni */}
      <div class={styles.cockpit}>
        {/* Colonna sinistra: Scena Energetica Canvas 2D */}
        <article
          class={`${styles.monolithFrame} ${stale ? `${styles.monolithFrameStale} ${styles.staleSurface}` : ''}`}
        >
          <header class={styles.monolithHeader}>
            <div>
              <div class="label-tech">FLUSSO FOTONICO MPPT</div>
              <div class="tnum" style={{ fontSize: '0.78rem', color: 'var(--ink-secondary)' }}>
                Campione {sample.ts ? fmtTime(sample.ts) : '—'} · {fmtAge(ageS)}
              </div>
            </div>
            <span class={styles.phaseBadge} style={{ color: phaseColor }}>
              <span class={styles.phaseDot} />
              <span>{phaseLabel(phase)}</span>
            </span>
          </header>

          <EnergyCanvas
            pvV={sample.pv_v}
            powerW={derived?.power_w ?? 0}
            chargeA={sample.charge_a}
            battV={sample.batt_v}
            phase={phase}
            loadOn={loadOn}
            chargeBlocked={chargeBlocked}
            stale={stale}
            reduceMotion={reduceMotion}
            cutoffV={cutoffV}
            floatV={floatV}
            chargeV={chargeV}
          />

          <footer class={styles.monolithFooter}>
            <div
              class={styles.loadStatus}
              style={{ color: loadOn ? 'var(--energy-float)' : 'var(--risk-critical)' }}
            >
              <span class={styles.loadDot} />
              <span>USCITA LOAD: {loadOn ? 'ACCESA' : 'SPENTA'}</span>
            </div>
            <span class="label-tech" style={{ textAlign: 'right' }}>
              {chargeBlocked ? 'CARICA BLOCCATA DA REMOTO' : 'ALIMENTA ROUTER 4G + ELFIN'}
            </span>
          </footer>
        </article>

        {/* Colonna destra */}
        <div class={styles.rightCol}>
          {/* Telemetria monumentale */}
          <section
            class={`${styles.telemetryBlock} ${stale ? styles.staleSurface : ''}`}
            aria-label="Telemetria monumentale"
          >
            <div class={styles.heroRow}>
              <div class={styles.heroPrimary}>
                <div class={styles.heroLabelRow}>
                  <span class="label-tech">TENSIONE BATTERIA (12V GEL)</span>
                  <span class="label-tech tnum" style={{ color: phaseColor }}>
                    {phaseLabel(phase)}
                  </span>
                </div>
                <div class={styles.heroVoltage}>{fmtV(sample.batt_v)}</div>
                <div class={styles.heroSubline}>
                  <span class="tnum">
                    Corrente carica:{' '}
                    <strong style={{ color: 'var(--ink-primary)' }}>{fmtA(sample.charge_a)}</strong>
                  </span>
                  <span class="tnum">
                    Potenza: <strong style={{ color: 'var(--energy-solar)' }}>{fmtW(derived?.power_w)}</strong>
                  </span>
                </div>
              </div>

              <div class={styles.heroSecondary}>
                <div class={styles.metricCell}>
                  <span class="label-tech">PANNELLO PV</span>
                  <span class={styles.metricValue} style={{ color: 'var(--energy-solar)' }}>
                    {fmtV(sample.pv_v, 1)}
                  </span>
                  <span class={styles.metricHint}>Tensione stringa</span>
                </div>
                <div class={styles.metricCell}>
                  <span class="label-tech">POTENZA</span>
                  <span class={styles.metricValue}>{fmtW(derived?.power_w)}</span>
                  <span class={styles.metricHint}>Calcolata lato server</span>
                </div>
                <div class={styles.metricCell}>
                  <span class="label-tech">ENERGIA OGGI</span>
                  <span class={styles.metricValue}>{fmtWh(derived?.day_energy_wh)}</span>
                  <span class={styles.metricHint}>Integrale server</span>
                </div>
                <div class={styles.metricCell}>
                  <span class="label-tech">ENERGIA TOTALE</span>
                  <span class={styles.metricValue}>{fmtWh(sample.total_wh)}</span>
                  <span class={styles.metricHint}>Cumulativo MPPT</span>
                </div>
              </div>
            </div>

            <div class={styles.metricGrid}>
              <div class={styles.metricCell}>
                <span class="label-tech">TEMP. BATTERIA</span>
                <span class={styles.metricValue}>{fmtTemp(sample.temp_batt_c)}</span>
                <span class={styles.metricHint}>Sonda esterna</span>
              </div>
              <div class={styles.metricCell}>
                <span class="label-tech">TEMP. INTERNA</span>
                <span class={styles.metricValue}>{fmtTemp(sample.temp_int_c)}</span>
                <span class={styles.metricHint}>Regolatore AP60C</span>
              </div>
              <div class={styles.metricCell}>
                <span class="label-tech">STATO LINEA</span>
                <span
                  class={styles.metricValue}
                  style={{
                    fontSize: '1rem',
                    color:
                      st?.link.status === 'online' && !offline
                        ? 'var(--energy-float)'
                        : 'var(--risk-caution)',
                  }}
                >
                  {linkLabel(st?.link.status, offline)}
                </span>
                <span class={styles.metricHint}>
                  Elfin {st?.link.identity_ok ? 'verificato' : 'non verificato'}
                </span>
              </div>
              <div class={styles.metricCell}>
                <span class="label-tech">ETÀ LETTURA</span>
                <span class={styles.metricValue} style={{ fontSize: '1rem' }}>
                  {fmtAge(ageS)}
                </span>
                <span class={styles.metricHint}>
                  {live ? 'Live 3 s attivo' : 'Riposo 30 s'}
                </span>
              </div>
            </div>
          </section>

          {/* Righello Margine Stacco Batteria */}
          <CutoffRuler
            battV={sample.batt_v}
            settingsValues={settingsValues}
            settingsAgeS={st?.settings?.age_s}
            isOperator={operator}
            refreshBusy={refreshSettingsBusy}
            onRefreshSettings={() => void handleRefreshSettings()}
            stale={stale}
          />

          {/* Contesto e diagnostica immediata */}
          <section class={styles.contextGrid} aria-label="Contesto e diagnostica immediata">
            <div class={styles.contextCell}>
              <span class="label-tech">MINIMO NOTTE SCORSA</span>
              <div class={styles.contextValRow}>
                <span class={styles.contextValue}>
                  {nightMin.loading ? 'Lettura…' : fmtV(nightMin.value)}
                </span>
                {nightMin.date && <span class="label-tech tnum">{nightMin.date}</span>}
              </div>
              <p class={styles.contextNote}>
                {nightMin.value !== null
                  ? `Margine minimo notturno sopra stacco: +${(nightMin.value - cutoffV).toFixed(2)} V.`
                  : 'Non ancora disponibile nei riepiloghi giornalieri.'}
              </p>
            </div>

            <div class={styles.contextCell}>
              <span class="label-tech">DERIVA OROLOGIO REGOLATORE</span>
              <div class={styles.contextValRow}>
                <span
                  class={styles.contextValue}
                  style={{ color: hasHighDrift ? 'var(--risk-caution)' : 'var(--ink-primary)' }}
                >
                  {typeof driftS === 'number'
                    ? `${driftS >= 0 ? '+' : '−'}${fmtDuration(Math.abs(driftS))}`
                    : '—'}
                </span>
                <span class="label-tech">
                  {typeof driftS !== 'number'
                    ? 'IN ATTESA'
                    : hasHighDrift
                      ? 'SFASATO > 60 S'
                      : 'ALLINEATO'}
                </span>
              </div>
              <p class={`${styles.contextNote} ${hasHighDrift ? styles.contextWarn : ''}`}>
                {typeof driftS !== 'number'
                  ? 'Scostamento tra orologio del regolatore e server non ancora rilevato.'
                  : hasHighDrift
                    ? 'Deriva > 60 s: il server ricalcola l’energia del giorno e ignora il contatore giornaliero interno del regolatore.'
                    : 'Scostamento tra orologio interno del regolatore e server nella norma.'}
              </p>
            </div>
          </section>

          {/* Azioni a tempo in corso (be-77) */}
          <section class={styles.timedPanel} aria-label="Azioni a tempo in corso">
            <div class={styles.timedHeader}>
              <span class="label-tech">AZIONI A TEMPO IN CORSO</span>
              <button
                type="button"
                class={styles.linkBtn}
                style={{ minHeight: '32px' }}
                onClick={() => void loadTimed(true)}
              >
                Aggiorna
              </button>
            </div>

            {timed.status === 'ready' && timed.items.length > 0 ? (
              <div class={styles.timedList}>
                {timed.items.map((item) => {
                  const rem =
                    typeof item.expires_at === 'number'
                      ? Math.max(0, item.expires_at - clockNow)
                      : Math.max(0, item.remaining_s);
                  return (
                    <div key={item.id} class={styles.timedItem}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>
                          {timedActionLabel(item.key)}
                        </div>
                        {item.restore_key && (
                          <div class={styles.actionSub}>
                            Ripristino automatico: <span class="mono">{item.restore_key}</span>
                          </div>
                        )}
                      </div>
                      <span class={styles.timedCountdown}>{fmtDuration(rem)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p class={styles.contextNote}>
                {timed.status === 'unavailable'
                  ? 'Nessuna azione a tempo attiva (endpoint /timed in attesa di attivazione be-77).'
                  : 'Nessuna azione a tempo in corso sul regolatore.'}
              </p>
            )}
          </section>

          {/* Pannello espandibile bit decodificati */}
          <BitMatrixPanel sample={sample} />

          {/* Azioni rapide */}
          <section class={styles.actionsPanel} aria-label="Azioni rapide">
            <div class={styles.actionsHead}>
              <span class="label-tech">AZIONI RAPIDE · PIANO E CONFERMA</span>
              {!operator && (
                <span class="label-tech" style={{ color: 'var(--risk-caution)' }}>
                  SOLO OPERATOR / ADMIN
                </span>
              )}
            </div>

            <div class={styles.actionsGrid}>
              <button
                type="button"
                class={styles.actionBtn}
                disabled={!operator}
                onClick={() =>
                  void openPlanFromSteps([{ type: 'command', key: 'backlight' }], {
                    title: 'Retroilluminazione display',
                    subtitle: 'Accende brevemente il display fisico sul regolatore MPPT (classe safe).',
                  })
                }
              >
                <span class={styles.actionBtnText}>
                  <span class={styles.actionTitle}>Retroilluminazione</span>
                  <span class={styles.actionSub}>Accendi schermo locale MPPT</span>
                </span>
                <span class={styles.actionBadge}>SAFE</span>
              </button>

              <button
                type="button"
                class={styles.actionBtn}
                disabled={!operator}
                onClick={() =>
                  void openPlanFromSteps([{ type: 'command', key: 'silence_buzzer' }], {
                    title: 'Silenzia cicalino',
                    subtitle: 'Tacita l’allarme acustico del regolatore (classe safe).',
                  })
                }
              >
                <span class={styles.actionBtnText}>
                  <span class={styles.actionTitle}>Silenzia cicalino</span>
                  <span class={styles.actionSub}>Tacita il buzzer locale</span>
                </span>
                <span class={styles.actionBadge}>SAFE</span>
              </button>

              <button
                type="button"
                class={`${styles.actionBtn} ${chargeBlocked ? styles.actionBtnHighlight : ''}`}
                disabled={!operator}
                onClick={() =>
                  void openPlanFromSteps([{ type: 'command', key: 'allow_charge' }], {
                    title: 'Consenti carica',
                    subtitle: 'Riabilita la carica fotovoltaica verso la batteria (classe safe).',
                  })
                }
              >
                <span class={styles.actionBtnText}>
                  <span class={styles.actionTitle}>Consenti carica</span>
                  <span class={styles.actionSub}>
                    {chargeBlocked ? 'Carica attualmente bloccata!' : 'Ripristina carica solare'}
                  </span>
                </span>
                <span
                  class={styles.actionBadge}
                  style={chargeBlocked ? { color: 'var(--risk-danger)', borderColor: 'var(--risk-danger)' } : undefined}
                >
                  SAFE
                </span>
              </button>

              <button
                type="button"
                class={styles.actionBtn}
                disabled={!operator || refreshSettingsBusy}
                onClick={() => void handleRefreshSettings()}
              >
                <span class={styles.actionBtnText}>
                  <span class={styles.actionTitle}>
                    {refreshSettingsBusy ? 'Rilettura in corso…' : 'Rileggi impostazioni'}
                  </span>
                  <span class={styles.actionSub}>Aggiorna soglie dal regolatore</span>
                </span>
                <span class={styles.actionBadge}>POLL</span>
              </button>
            </div>

            {settingsFeedback && (
              <p class={`${styles.feedbackNote} ${settingsFeedback.isError ? styles.feedbackErr : ''}`}>
                {settingsFeedback.text}
              </p>
            )}

            <div class={styles.simRow}>
              <div class={styles.actionBtnText}>
                <span class={styles.actionTitle} style={{ fontSize: '0.84rem' }}>
                  Cadenza streaming: <span class="mono">{live ? 'LIVE 3s' : 'RIPOSO 30s'}</span>
                </span>
                <span class={styles.actionSub}>
                  La modalità LIVE 3s consuma traffico dati SIM: attivala solo mentre osservi.
                </span>
              </div>

              <button
                type="button"
                class={`${styles.actionBtn} ${live ? styles.actionBtnLiveOn : ''}`}
                style={{ minHeight: '44px', flexShrink: 0 }}
                aria-pressed={live}
                onClick={() => setLiveMode(!live)}
              >
                <span class={styles.actionTitle} style={{ fontSize: '0.8rem' }}>
                  {live ? 'Disattiva LIVE 3s' : 'Attiva LIVE 3s'}
                </span>
                <span class="label-tech mono">{streamLabel.value.toUpperCase()}</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}
