import { useEffect, useState } from 'preact/hooks';
import { getMeta } from '@/core/api/client';
import {
  fmtAge,
  fmtBytes,
  fmtDateTime,
  fmtDuration,
  fmtV,
  phaseLabel,
} from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import {
  applyPwaUpdate,
  autoLiveOnOpen,
  browserOffline,
  canInstallPwa,
  manualReduceMotion,
  promptInstallPwa,
  setAutoLiveOnOpen,
  setManualReduceMotion,
  shouldReduceMotion,
  swNeedRefresh,
  swOfflineReady,
} from '@/core/pwa/store';
import {
  appState,
  cachedAtTs,
  fromOfflineCache,
  metaInfo,
  nowSec,
  streamLabel,
} from '@/core/state/store';
import styles from './AuthSection.module.css';
import {
  clearOfflineCacheSnapshot,
  OFFLINE_CACHE_KEY,
  readOfflineCacheSnapshot,
  type OfflineCacheSnapshot,
} from './cacheInfo';

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches) || nav.standalone === true
  );
}

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function PwaCenter() {
  const scenario = getMockScenario();
  const canInstall = canInstallPwa.value;
  const needRefresh = swNeedRefresh.value;
  const offlineReady = swOfflineReady.value;
  const offline = browserOffline.value;
  const autoLive = autoLiveOnOpen.value;
  const reduceManual = manualReduceMotion.value;
  const reduceEffective = shouldReduceMotion.value;
  const meta = metaInfo.value;
  const clockNow = nowSec.value;
  const cachedMemTs = cachedAtTs.value;
  const memOffline = fromOfflineCache.value;
  const currentAppState = appState.value;

  const [standalone] = useState<boolean>(() => isRunningStandalone());
  const [ios] = useState<boolean>(() => isIosDevice());
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [cacheFeedback, setCacheFeedback] = useState<string | null>(null);
  const [cacheSnap, setCacheSnap] = useState<OfflineCacheSnapshot>(() =>
    readOfflineCacheSnapshot(),
  );

  // Rilegge la cache reale ogni volta che lo stato live si aggiorna
  useEffect(() => {
    setCacheSnap(readOfflineCacheSnapshot());
  }, [currentAppState, memOffline]);

  const loadMeta = async () => {
    if (scenario === 'empty' || scenario === 'loading' || scenario === 'error') return;
    setMetaLoading(true);
    setMetaError(null);
    try {
      const m = await getMeta();
      metaInfo.value = m;
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'Servizio non raggiungibile');
    } finally {
      setMetaLoading(false);
    }
  };

  useEffect(() => {
    if (!metaInfo.value && !offline && scenario !== 'empty' && scenario !== 'loading' && scenario !== 'error') {
      void loadMeta();
    }
  }, [offline, scenario]);

  const handleInstall = async () => {
    setInstallFeedback(null);
    const accepted = await promptInstallPwa();
    setInstallFeedback(
      accepted
        ? 'Installazione avviata: controlla la schermata Home del dispositivo.'
        : 'Installazione rimandata: puoi riprovare in qualsiasi momento.',
    );
  };

  const handleUpdateSw = async () => {
    setUpdateBusy(true);
    try {
      await applyPwaUpdate();
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleClearCache = () => {
    const ok = clearOfflineCacheSnapshot();
    setCacheSnap(readOfflineCacheSnapshot());
    setCacheFeedback(
      ok
        ? 'Cache offline svuotata (mppt_last_state_v1 rimossa).'
        : 'Impossibile accedere a localStorage per svuotare la cache.',
    );
  };

  const swSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

  const effectiveSavedAt = cacheSnap.savedAt ?? (memOffline ? cachedMemTs : null);
  const effectiveAge =
    effectiveSavedAt !== null ? Math.max(0, clockNow - effectiveSavedAt) : null;
  const effectiveBattV =
    cacheSnap.battV ?? (memOffline ? currentAppState?.sample?.batt_v ?? null : null);
  const effectivePhase =
    cacheSnap.phase ?? (memOffline ? currentAppState?.derived?.phase ?? null : null);
  const hasAnyOfflineInfo = cacheSnap.present || memOffline;

  return (
    <section class={styles.pwaCenter} aria-label="Centro App, PWA e Offline">
      <header class={styles.sectionHead}>
        <div>
          <div class="label-tech">CENTRO APP · PWA & OFFLINE</div>
          <h2 class={styles.sectionTitle}>Installazione, cache e preferenze</h2>
        </div>

        <span
          class={`${styles.pill} ${
            offline ? styles.pillCritical : offlineReady ? styles.pillOk : ''
          }`}
        >
          <span class={styles.pillDot} />
          {offline ? 'BROWSER OFFLINE' : offlineReady ? 'OFFLINE READY' : 'RETE ATTIVA'}
        </span>
      </header>

      {/* 1. Installazione e Service Worker */}
      <div class={styles.pwaBlock}>
        <div class={styles.blockHead}>
          <span class="label-tech">INSTALLAZIONE PWA & SERVICE WORKER</span>
          {standalone ? (
            <span class={`${styles.pill} ${styles.pillOk}`}>STANDALONE ATTIVA</span>
          ) : canInstall ? (
            <span class={`${styles.pill} ${styles.pillSolar}`}>INSTALLABILE</span>
          ) : (
            <span class={styles.pill}>BROWSER WEB</span>
          )}
        </div>

        {needRefresh && (
          <div class={`${styles.banner} ${styles.bannerInfo}`} role="status">
            <div class={styles.bannerText}>
              <span class={styles.bannerTitle}>Nuova versione disponibile</span>
              <span class={styles.bannerDetail}>
                Il Service Worker ha scaricato un aggiornamento della PWA pronto all’attivazione.
              </span>
            </div>
            <button
              type="button"
              class={styles.btnAccentSolar}
              disabled={updateBusy}
              onClick={() => void handleUpdateSw()}
            >
              {updateBusy ? 'Aggiornamento…' : 'Aggiorna app alla nuova versione'}
            </button>
          </div>
        )}

        <div class={styles.rowBetween}>
          <p class={styles.textMuted}>
            Service Worker:{' '}
            <strong>
              {!swSupported
                ? 'Non supportato in questo browser'
                : needRefresh
                  ? 'Aggiornamento pronto'
                  : offlineReady
                    ? 'Cache shell pronta per avvio offline'
                    : 'Registrato'}
            </strong>{' '}
            · Flusso: <span class="mono">{streamLabel.value}</span>
          </p>

          {canInstall && !standalone && (
            <button
              type="button"
              class={styles.btnAccentFloat}
              onClick={() => void handleInstall()}
            >
              Installa come app
            </button>
          )}
        </div>

        {installFeedback && <p class={styles.textMuted}>{installFeedback}</p>}

        {!standalone && !canInstall && (
          <div class={styles.guideGrid}>
            <div class={`${styles.guideCell} ${ios ? styles.guideCellActive : ''}`}>
              <span class="label-tech">IPHONE / IPAD (SAFARI)</span>
              <p class={styles.textMuted}>
                Tocca l’icona <strong>Condividi</strong> nella barra di Safari e scegli{' '}
                <strong>Aggiungi alla schermata Home</strong>.
              </p>
            </div>
            <div class={`${styles.guideCell} ${!ios ? styles.guideCellActive : ''}`}>
              <span class="label-tech">ANDROID / CHROME</span>
              <p class={styles.textMuted}>
                Apri il menu <strong>⋮</strong> del browser e seleziona{' '}
                <strong>Installa app</strong> oppure <strong>Aggiungi a schermata Home</strong>.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* 2. Cache Offline localStorage */}
      <div class={styles.pwaBlock}>
        <div class={styles.blockHead}>
          <div>
            <span class="label-tech">CACHE TELEMETRIA OFFLINE</span>
            <div class={styles.factorMeta}>
              Chiave <span class="mono">{OFFLINE_CACHE_KEY}</span>
            </div>
          </div>

          <button
            type="button"
            class={styles.btnSecondary}
            disabled={!cacheSnap.present}
            onClick={handleClearCache}
          >
            Svuota cache offline
          </button>
        </div>

        {cacheSnap.corrupted ? (
          <div class={styles.diagBox}>
            <span class={styles.diagTitle}>Cache locale non leggibile</span>
            <p class={styles.diagText}>
              Occupazione <span class="tnum">{fmtBytes(cacheSnap.bytes)}</span>. Svuota la cache
              offline per ripristinare il salvataggio pulito.
            </p>
          </div>
        ) : !hasAnyOfflineInfo ? (
          <div class={styles.emptyBox}>
            <span class="label-tech">NESSUNA LETTURA IN CACHE</span>
            <p class={styles.textMuted}>
              Appena il servizio fornisce uno stato valido, l’ultima lettura viene salvata
              localmente per la consultazione offline.
            </p>
          </div>
        ) : (
          <div class={styles.cacheMatrix}>
            <div class={styles.cacheCell}>
              <span class="label-tech">SALVATAGGIO</span>
              <span class={`${styles.specValue} tnum`}>
                {effectiveSavedAt ? fmtDateTime(effectiveSavedAt) : '—'}
              </span>
              <span class={`${styles.specSub} tnum`}>
                {effectiveAge !== null ? fmtAge(effectiveAge) : 'Età sconosciuta'}
              </span>
            </div>

            <div class={styles.cacheCell}>
              <span class="label-tech">DIMENSIONE STIMATA</span>
              <span class={`${styles.specValue} tnum`}>
                {cacheSnap.present ? fmtBytes(cacheSnap.bytes) : '0 B (simulata)'}
              </span>
              <span class={styles.specSub}>
                {memOffline ? 'Attualmente in uso (stale)' : 'Pronta per fallback offline'}
              </span>
            </div>

            <div class={styles.cacheCell}>
              <span class="label-tech">ULTIMA BATTERIA</span>
              <span class={`${styles.specValue} tnum`}>{fmtV(effectiveBattV)}</span>
              <span class={styles.specSub}>
                {effectivePhase ? `Fase: ${phaseLabel(effectivePhase)}` : 'Fase n/d'}
              </span>
            </div>

            <div class={styles.cacheCell}>
              <span class="label-tech">CAMPIONE</span>
              <span class={`${styles.specValue} tnum`}>
                {cacheSnap.sampleTs ? fmtDateTime(cacheSnap.sampleTs) : '—'}
              </span>
              <span class={styles.specSub}>Link: {cacheSnap.linkStatus || '—'}</span>
            </div>
          </div>
        )}

        {cacheFeedback && <p class={styles.textMuted}>{cacheFeedback}</p>}
      </div>

      {/* 3. Preferenze locali */}
      <div class={styles.pwaBlock}>
        <span class="label-tech">PREFERENZE LOCALI DISPOSITIVO</span>

        <label class={styles.prefItem}>
          <span class={styles.prefText}>
            <span class={styles.prefTitle}>Avvia flusso LIVE (3 s) all’apertura</span>
            <span class={styles.prefHint}>
              Attiva subito il polling ad alta frequenza invece del riposo a 30 s.
            </span>
            <span class={styles.prefSimWarn}>
              Avviso traffico SIM: consuma fino a 10× più dati sulla SIM 4G del sito.
            </span>
          </span>
          <span class={`${styles.switchTrack} ${autoLive ? styles.switchOn : ''}`}>
            <input
              class={styles.switchInput}
              type="checkbox"
              role="switch"
              aria-checked={autoLive}
              checked={autoLive}
              onChange={(e) => setAutoLiveOnOpen((e.target as HTMLInputElement).checked)}
            />
            <span class={styles.switchThumb} />
          </span>
        </label>

        <label class={styles.prefItem}>
          <span class={styles.prefText}>
            <span class={styles.prefTitle}>Riduci animazioni continue</span>
            <span class={styles.prefHint}>
              Disattiva particelle e transizioni per risparmiare batteria su telefono.
              {reduceEffective && !reduceManual
                ? ' (Attivo anche da impostazione di sistema.)'
                : ''}
            </span>
          </span>
          <span class={`${styles.switchTrack} ${reduceManual ? styles.switchOn : ''}`}>
            <input
              class={styles.switchInput}
              type="checkbox"
              role="switch"
              aria-checked={reduceManual}
              checked={reduceManual}
              onChange={(e) => setManualReduceMotion((e.target as HTMLInputElement).checked)}
            />
            <span class={styles.switchThumb} />
          </span>
        </label>
      </div>

      {/* 4. Info Servizio (metaInfo) */}
      <div class={styles.pwaBlock}>
        <div class={styles.blockHead}>
          <span class="label-tech">SERVIZIO BACKEND (/META)</span>
          {scenario !== 'empty' && scenario !== 'loading' && (
            <button
              type="button"
              class={styles.btnSecondary}
              disabled={metaLoading || offline}
              onClick={() => void loadMeta()}
            >
              {metaLoading ? 'Leggo…' : 'Aggiorna'}
            </button>
          )}
        </div>

        {metaLoading && !meta ? (
          <div class={styles.emptyBox} aria-busy="true">
            <div class="label-tech">LETTURA METADATI SERVIZIO…</div>
            <div class={styles.skeletonBar} style={{ width: '60%' }} />
          </div>
        ) : meta ? (
          <div class={styles.metaGrid}>
            <div class={styles.metaCell}>
              <span class="label-tech">SERVIZIO</span>
              <span class={`${styles.specValue} mono`}>{meta.name}</span>
              <span class={styles.specSub}>
                Schema API: <span class="tnum">{meta.schema_version ?? '—'}</span>
              </span>
            </div>
            <div class={styles.metaCell}>
              <span class="label-tech">VERSIONE</span>
              <span class={`${styles.specValue} mono`}>{meta.version}</span>
              <span class={styles.specSub}>Fuso: {meta.tz}</span>
            </div>
            <div class={styles.metaCell}>
              <span class="label-tech">AVVIATO IL</span>
              <span class={`${styles.specValue} tnum`}>{fmtDateTime(meta.started_at)}</span>
            </div>
            <div class={styles.metaCell}>
              <span class="label-tech">UPTIME</span>
              <span class={`${styles.specValue} tnum`}>
                {fmtDuration(Math.max(0, clockNow - meta.started_at))}
              </span>
            </div>
          </div>
        ) : (
          <div class={styles.emptyBox}>
            <span class="label-tech">METADATI NON DISPONIBILI</span>
            <p class={styles.textMuted}>
              {metaError || 'Nessuna informazione di versione ricevuta dal servizio mpptd.'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
