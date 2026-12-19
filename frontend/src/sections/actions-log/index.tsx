import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError } from '@/core/api/client';
import { fmtAge } from '@/core/format';
import { getMockScenario } from '@/core/mock/scenarios';
import { shouldReduceMotion } from '@/core/pwa/store';
import { navigate } from '@/core/router';
import {
  appState,
  fromOfflineCache,
  isStale,
  nowSec,
  sampleAgeS,
  streamLabel,
  streamStatus,
  subscribeActionEvents,
} from '@/core/state/store';
import { ActionTapeRow } from './ActionTapeRow';
import {
  type ActionClassFilter,
  type ActionKindFilter,
  type ActionPeriodFilter,
  type ActionStateFilter,
  type ActorCategory,
  fetchActionDetailById,
  fetchActionsList,
  filterActions,
  isActionDetailSupported,
  mergeSseActionEvent,
  normalizeActionRow,
  type NormalizedAction,
} from './actionsData';
import styles from './ActionsLogSection.module.css';
import { AuditFilterTape } from './AuditFilterTape';

export default function ActionsLogSection() {
  const scenario = getMockScenario();
  const isMockEmpty = scenario === 'empty';
  const isMockLoading = scenario === 'loading';
  const isMockError = scenario === 'error';
  const allowLiveApi = scenario === null || scenario === 'admin';

  const stale = isStale.value;
  const offline = fromOfflineCache.value;
  const age = sampleAgeS.value;
  const nowUnix = nowSec.value;
  const sseState = streamStatus.value;
  const reduceMotion = shouldReduceMotion.value;
  const globalLink = appState.value?.link.status ?? 'offline';

  // Filtri server (`kind`, `state`, `limit`)
  const [kindFilter, setKindFilter] = useState<ActionKindFilter>('all');
  const [stateFilter, setStateFilter] = useState<ActionStateFilter>('all');
  const [limit, setLimit] = useState<number>(200);

  // Filtri client (`class`, `actor`, `period`, `search`)
  const [classFilter, setClassFilter] = useState<ActionClassFilter>('all');
  const [actorFilter, setActorFilter] = useState<ActorCategory>('all');
  const [periodFilter, setPeriodFilter] = useState<ActionPeriodFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Stato archivio azioni
  const [items, setItems] = useState<NormalizedAction[]>([]);
  const [actionsLink, setActionsLink] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Espansione in-place e dettagli on-demand (be-79 via OpenAPI)
  const [expandedUids, setExpandedUids] = useState<Record<string, boolean>>({});
  const [detailApiAvailable, setDetailApiAvailable] = useState<boolean>(false);
  const [detailLoadingById, setDetailLoadingById] = useState<Record<number, boolean>>({});
  const [detailErrorById, setDetailErrorById] = useState<Record<number, string>>({});
  const fetchedDetailIdsRef = useRef<Set<number>>(new Set());

  const loadSeqRef = useRef(0);
  const sseRefreshTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (sseRefreshTimerRef.current !== null) {
        window.clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = null;
      }
    };
  }, []);

  // Sonda OpenAPI una sola volta per verificare be-79 senza mai provocare 404 in console
  useEffect(() => {
    let active = true;
    void isActionDetailSupported().then((supported) => {
      if (active && mountedRef.current) {
        setDetailApiAvailable(supported);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const loadActions = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (isMockEmpty) {
        setItems([]);
        setActionsLink('offline');
        setLoading(false);
        setRefreshing(false);
        setErrorMsg(null);
        setLastUpdatedAt(Math.floor(Date.now() / 1000));
        return;
      }
      if (isMockLoading) {
        setLoading(true);
        setErrorMsg(null);
        return;
      }
      if (isMockError) {
        setItems([]);
        setLoading(false);
        setRefreshing(false);
        setErrorMsg('Servizio registro azioni non raggiungibile (503).');
        return;
      }

      const seq = ++loadSeqRef.current;
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMsg(null);

      try {
        const res = await fetchActionsList({
          kind: kindFilter,
          state: stateFilter,
          limit,
        });
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        const normalized = (res.items ?? []).map(normalizeActionRow);
        setItems(normalized);
        setActionsLink(res.link ?? null);
        setLastUpdatedAt(Math.floor(Date.now() / 1000));
        setErrorMsg(null);
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setErrorMsg(
          err instanceof ApiError
            ? err.detail
            : 'Impossibile leggere il registro delle azioni dal backend.',
        );
      } finally {
        if (mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [isMockEmpty, isMockLoading, isMockError, kindFilter, stateFilter, limit],
  );

  useEffect(() => {
    void loadActions();
  }, [loadActions, refreshTick]);

  // Aggiornamento in tempo reale tramite stream SSE (`action`)
  useEffect(() => {
    if (!allowLiveApi) return;

    const unsub = subscribeActionEvents((ev) => {
      if (!mountedRef.current) return;
      setItems((prev) => mergeSseActionEvent(prev, ev));

      // Ricarica silenziosa con debounce per ottenere TX/RX e payload completi dal DB
      if (sseRefreshTimerRef.current !== null) {
        window.clearTimeout(sseRefreshTimerRef.current);
      }
      sseRefreshTimerRef.current = window.setTimeout(() => {
        sseRefreshTimerRef.current = null;
        if (mountedRef.current) {
          void loadActions({ silent: true });
        }
      }, 320);
    });

    return () => {
      unsub();
    };
  }, [allowLiveApi, loadActions]);

  const handleToggleRow = useCallback(
    (item: NormalizedAction) => {
      const nextExpanded = !expandedUids[item.uid];
      setExpandedUids((prev) => ({
        ...prev,
        [item.uid]: nextExpanded,
      }));

      // Se be-79 è presente in OpenAPI e la riga non ha ancora entrambi i frame, carica GET /actions/{id}
      if (
        nextExpanded &&
        detailApiAvailable &&
        item.id !== null &&
        (!item.tx || !item.rx) &&
        !fetchedDetailIdsRef.current.has(item.id)
      ) {
        const targetId = item.id;
        fetchedDetailIdsRef.current.add(targetId);
        setDetailLoadingById((prev) => ({ ...prev, [targetId]: true }));
        setDetailErrorById((prev) => {
          const copy = { ...prev };
          delete copy[targetId];
          return copy;
        });

        void fetchActionDetailById(targetId)
          .then((detailRow) => {
            if (!mountedRef.current || !detailRow) return;
            const enriched = normalizeActionRow(detailRow);
            setItems((prev) =>
              prev.map((row) => (row.id === targetId ? enriched : row)),
            );
          })
          .catch((err) => {
            if (!mountedRef.current) return;
            fetchedDetailIdsRef.current.delete(targetId);
            setDetailErrorById((prev) => ({
              ...prev,
              [targetId]:
                err instanceof ApiError
                  ? err.detail
                  : 'Impossibile recuperare il dettaglio frame dell’azione.',
            }));
          })
          .finally(() => {
            if (mountedRef.current) {
              setDetailLoadingById((prev) => ({ ...prev, [targetId]: false }));
            }
          });
      }
    },
    [expandedUids, detailApiAvailable],
  );

  const distinctActors = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      if (!map.has(item.actor)) {
        map.set(item.actor, item.parsedActor.displayLabel);
      }
    }
    return Array.from(map.entries())
      .map(([raw, label]) => ({ raw, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it'));
  }, [items]);

  const filteredItems = useMemo(
    () =>
      filterActions(
        items,
        {
          kind: kindFilter,
          state: stateFilter,
          riskClass: classFilter,
          actor: actorFilter,
          period: periodFilter,
          search: searchQuery,
        },
        nowUnix,
      ),
    [items, kindFilter, stateFilter, classFilter, actorFilter, periodFilter, searchQuery, nowUnix],
  );

  const appliedCount = useMemo(
    () => filteredItems.filter((i) => i.state === 'applied').length,
    [filteredItems],
  );
  const anomalyCount = filteredItems.length - appliedCount;

  const hasActiveFilters =
    kindFilter !== 'all' ||
    stateFilter !== 'all' ||
    classFilter !== 'all' ||
    actorFilter !== 'all' ||
    periodFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const resetAllFilters = useCallback(() => {
    setKindFilter('all');
    setStateFilter('all');
    setClassFilter('all');
    setActorFilter('all');
    setPeriodFilter('all');
    setSearchQuery('');
  }, []);

  const handleFilterByPlan = useCallback((planId: string) => {
    setKindFilter('all');
    setStateFilter('all');
    setClassFilter('all');
    setActorFilter('all');
    setPeriodFilter('all');
    setSearchQuery(planId);
  }, []);

  const effectiveLink = actionsLink || globalLink;
  const showStaleBanner =
    !isMockLoading &&
    !isMockError &&
    (stale || offline || effectiveLink !== 'online');

  const sseOnline = allowLiveApi && sseState === 'open';

  return (
    <div class={styles.page}>
      {/* Testata Nastro Audit */}
      <header class={`${styles.ledgerHeader} ${showStaleBanner ? styles.ledgerHeaderStale : ''}`}>
        <div class={styles.headerMain}>
          <div class={styles.headerTitleBlock}>
            <div class={styles.kickerRow}>
              <span class="label-tech">REGISTRO AUDIT · SOLO IN AGGIUNTA</span>
              <span class={`${styles.sseBadge} ${sseOnline ? '' : styles.sseBadgeMuted}`}>
                <span
                  class={`${styles.sseDot} ${!sseOnline || reduceMotion ? styles.sseDotStatic : ''}`}
                />
                <span>{sseOnline ? 'SSE IN DIRETTA' : `FLUSSO ${streamLabel.value.toUpperCase()}`}</span>
              </span>
            </div>
            <h1 class={styles.title}>Registro delle azioni</h1>
            <p class={styles.subtitle}>
              Nastro cronologico immutabile di comandi C0, scritture D0, automazioni e frame TX/RX.
            </p>
          </div>

          <div class={styles.headerRight}>
            <div class={styles.metricsStrip} aria-label="Contatori registro">
              <div class={styles.metricCell}>
                <span class="label-tech">VOCI</span>
                <span class={`${styles.metricVal} tnum`}>{filteredItems.length}</span>
              </div>
              <div class={styles.metricCell}>
                <span class="label-tech">APPLICATE</span>
                <span class={`${styles.metricVal} ${styles.metricValOk} tnum`}>
                  {appliedCount}
                </span>
              </div>
              <div class={styles.metricCell}>
                <span class="label-tech">ANOMALIE</span>
                <span
                  class={`${styles.metricVal} ${anomalyCount > 0 ? styles.metricValWarn : ''} tnum`}
                >
                  {anomalyCount}
                </span>
              </div>
            </div>

            <button
              type="button"
              class={styles.refreshBtn}
              disabled={loading || refreshing || isMockLoading}
              onClick={() => setRefreshTick((t) => t + 1)}
            >
              {refreshing ? 'Aggiornamento…' : 'Ricarica'}
            </button>
          </div>
        </div>
      </header>

      {/* Avviso collegamento / dato stale */}
      {showStaleBanner && (
        <div class={styles.staleRibbon} role="status">
          <span>
            {offline
              ? 'Archivio letto in modalità offline o cache: nuove azioni non sono inviabili.'
              : effectiveLink !== 'online'
                ? `Collegamento sito «${effectiveLink}»: il registro storico resta consultabile, ma nuove esecuzioni sul bus potrebbero fallire.`
                : 'Telemetria non fresca (stale): verificare lo stato del collegamento prima di eseguire comandi.'}
          </span>
          <span class={styles.staleRibbonMeta}>
            {age !== null ? `Campione ${fmtAge(age)}` : 'Nessun campione live'}
          </span>
        </div>
      )}

      {/* Barra filtri multi-criterio */}
      <AuditFilterTape
        kind={kindFilter}
        onKindChange={setKindFilter}
        state={stateFilter}
        onStateChange={setStateFilter}
        riskClass={classFilter}
        onRiskClassChange={setClassFilter}
        actor={actorFilter}
        onActorChange={setActorFilter}
        distinctActors={distinctActors}
        period={periodFilter}
        onPeriodChange={setPeriodFilter}
        search={searchQuery}
        onSearchChange={setSearchQuery}
        limit={limit}
        onLimitChange={setLimit}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={resetAllFilters}
      />

      {/* Riepilogo conteggio e stato caricamento */}
      <div class={styles.ledgerStatusBar}>
        <span class="tnum">
          {loading
            ? 'Sincronizzazione archivio…'
            : `${filteredItems.length} di ${items.length} azioni mostrate (limite server ${limit})`}
        </span>
        {lastUpdatedAt && !loading && (
          <span class="tnum">Aggiornato {fmtAge(Math.max(0, nowUnix - lastUpdatedAt))}</span>
        )}
      </div>

      {/* Stato caricamento */}
      {loading && items.length === 0 && (
        <div class={styles.skeletonTape} role="status" aria-label="Caricamento registro azioni">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div key={idx} class={styles.skeletonRow}>
              <div class={styles.skeletonBar} style={{ width: '92px' }} />
              <div class={styles.skeletonBar} style={{ width: '48px' }} />
              <div class={styles.skeletonBar} style={{ flex: 1 }} />
              <div class={styles.skeletonBar} style={{ width: '78px' }} />
            </div>
          ))}
        </div>
      )}

      {/* Stato errore */}
      {!loading && errorMsg && items.length === 0 && (
        <div class={`${styles.stateBox} ${styles.stateBoxError}`} role="alert">
          <span class="label-tech">ERRORE LETTURA REGISTRO</span>
          <h2 class={styles.stateTitle}>Impossibile caricare il nastro azioni</h2>
          <p class={styles.stateDesc}>{errorMsg}</p>
          <button
            type="button"
            class={styles.refreshBtn}
            onClick={() => setRefreshTick((t) => t + 1)}
          >
            Riprova ora
          </button>
        </div>
      )}

      {/* Errore non bloccante se erano già presenti righe */}
      {errorMsg && items.length > 0 && (
        <div class={`${styles.staleRibbon}`} role="alert">
          <span>Errore durante l’aggiornamento: {errorMsg}</span>
          <button
            type="button"
            class={styles.jumpBtn}
            onClick={() => setRefreshTick((t) => t + 1)}
          >
            Riprova
          </button>
        </div>
      )}

      {/* Stato vuoto autorevole (server ha restituito []) */}
      {!loading && !errorMsg && items.length === 0 && (
        <div class={styles.stateBox}>
          <span class="label-tech">ARCHIVIO VUOTO</span>
          <h2 class={styles.stateTitle}>Nessuna azione registrata in questo archivio</h2>
          <p class={styles.stateDesc}>
            {kindFilter !== 'all' || stateFilter !== 'all'
              ? 'Nessuna voce corrisponde ai filtri tipo/esito richiesti al server.'
              : 'Ogni comando inviato al regolatore, scrittura di parametro, azione automatica o frame grezzo verrà inciso qui in ordine cronologico con i relativi byte TX/RX.'}
          </p>
          <div class={styles.drawerActions}>
            {hasActiveFilters ? (
              <button type="button" class={styles.jumpBtnPrimary} onClick={resetAllFilters}>
                Mostra tutto l’archivio
              </button>
            ) : (
              <button
                type="button"
                class={styles.jumpBtnPrimary}
                onClick={() => navigate('/controllo')}
              >
                Vai a Controllo regolatore →
              </button>
            )}
            <button
              type="button"
              class={styles.jumpBtn}
              onClick={() => setRefreshTick((t) => t + 1)}
            >
              Ricontrolla archivio
            </button>
          </div>
        </div>
      )}

      {/* Stato vuoto per filtri client */}
      {!loading && items.length > 0 && filteredItems.length === 0 && (
        <div class={styles.stateBox}>
          <span class="label-tech">FILTRI ATTIVI · 0 RISULTATI</span>
          <h2 class={styles.stateTitle}>Nessuna azione corrisponde ai filtri selezionati</h2>
          <p class={styles.stateDesc}>
            Sono presenti {items.length} azioni caricate dal server, ma nessuna soddisfa tutti i
            criteri correnti (classe, autore, periodo o testo cercato).
          </p>
          <button type="button" class={styles.jumpBtnPrimary} onClick={resetAllFilters}>
            Azzera tutti i filtri
          </button>
        </div>
      )}

      {/* Nastro cronologico */}
      {filteredItems.length > 0 && (
        <div class={styles.tapeContainer} aria-label="Nastro cronologico azioni">
          <div class={styles.tapeColumnsHead} aria-hidden="true">
            <span />
            <span class="label-tech">ORA · ID</span>
            <span class="label-tech">TIPO · CLASSE</span>
            <span class="label-tech">AZIONE · DELTA</span>
            <span class="label-tech">ATTORE · ORIGINE</span>
            <span class="label-tech" style={{ textAlign: 'right' }}>
              ESITO
            </span>
          </div>

          <div class={styles.tapeList}>
            {filteredItems.map((item) => (
              <ActionTapeRow
                key={item.uid}
                item={item}
                nowUnix={nowUnix}
                expanded={Boolean(expandedUids[item.uid])}
                onToggle={() => handleToggleRow(item)}
                onFilterByPlan={handleFilterByPlan}
                detailLoading={
                  item.id !== null ? Boolean(detailLoadingById[item.id]) : false
                }
                detailError={item.id !== null ? (detailErrorById[item.id] ?? null) : null}
                detailApiAvailable={detailApiAvailable}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
