import { useEffect, useState } from 'preact/hooks';
import { ApiError, getSettingsHistory } from '@/core/api/client';
import type { Schemas } from '@/core/api/types';
import { fmtAge, fmtDateTime, riskColorVar } from '@/core/format';
import { nowSec } from '@/core/state/store';
import { diffDecodedSnapshots, summarizeDecodedSnapshot } from './controlMeta';
import styles from './HistoryTimeline.module.css';

interface HistoryTimelineProps {
  refreshToken: number;
}

type HistoryFilter = 'all' | 'external' | 'changes';

const PAGE_SIZE = 50;

export function HistoryTimeline({ refreshToken }: HistoryTimelineProps) {
  const [items, setItems] = useState<Schemas['SettingsHistoryItem'][]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const loadInitial = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getSettingsHistory({ limit: PAGE_SIZE });
      setItems(res.items || []);
      setNextBefore(res.next_before ?? null);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.detail : 'Impossibile leggere la cronologia impostazioni B2',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInitial();
  }, [refreshToken]);

  const loadMore = async () => {
    if (nextBefore == null || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getSettingsHistory({ limit: PAGE_SIZE, before: nextBefore });
      setItems((prev) => [...prev, ...(res.items || [])]);
      setNextBefore(res.next_before ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Errore nel caricamento pagine precedenti');
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleExpand = (idKey: string) => {
    setExpandedKeys((prev) => ({ ...prev, [idKey]: !prev[idKey] }));
  };

  // Calcola il diff di ciascuna istantanea rispetto alla precedente cronologica (items[i + 1])
  const computedRows = items.map((item, idx) => {
    const prev = idx + 1 < items.length ? items[idx + 1] : null;
    const diffs = prev ? diffDecodedSnapshots(item.decoded, prev.decoded) : [];
    const isBaseline = prev === null && nextBefore == null;
    return { item, idx, prev, diffs, isBaseline };
  });

  const externalCount = computedRows.filter((r) => r.item.source === 'external').length;
  const filteredRows = computedRows.filter((r) => {
    if (filter === 'external') return r.item.source === 'external';
    if (filter === 'changes') {
      return r.diffs.length > 0 || r.item.source === 'external' || r.isBaseline;
    }
    return true;
  });

  return (
    <div class={styles.wrap}>
      <div class={styles.toolbar}>
        <div class={styles.filterGroup} role="group" aria-label="Filtro storia B2">
          <button
            type="button"
            class={`${styles.filterBtn} ${filter === 'all' ? styles.filterBtnActive : ''}`}
            onClick={() => setFilter('all')}
          >
            Tutte ({items.length})
          </button>
          <button
            type="button"
            class={`${styles.filterBtn} ${filter === 'changes' ? styles.filterBtnActive : ''}`}
            onClick={() => setFilter('changes')}
          >
            Con variazioni
          </button>
          <button
            type="button"
            class={`${styles.filterBtn} ${filter === 'external' ? styles.filterBtnActive : ''}`}
            onClick={() => setFilter('external')}
          >
            Tastierino sul posto ({externalCount})
          </button>
        </div>

        <button
          type="button"
          class={styles.refreshBtn}
          disabled={loading}
          onClick={() => void loadInitial()}
        >
          {loading ? 'Aggiornamento…' : 'Aggiorna cronologia'}
        </button>
      </div>

      {loading && items.length === 0 && (
        <div class={styles.stateBox}>
          <span class="label-tech">CARICAMENTO CRONOLOGIA B2…</span>
          <span>Lettura istantanee salvate dall'archivio del servizio.</span>
        </div>
      )}

      {error && (
        <div class={styles.stateBox} style={{ borderColor: 'var(--risk-critical)' }}>
          <strong>Errore lettura storia B2</strong>
          <span>{error}</span>
          <div>
            <button
              type="button"
              class={styles.refreshBtn}
              onClick={() => void loadInitial()}
            >
              Riprova
            </button>
          </div>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div class={styles.stateBox}>
          <span class="label-tech">ARCHIVIO VUOTO</span>
          <span>Nessuna istantanea di impostazioni B2 registrata finora.</span>
        </div>
      )}

      {!loading && items.length > 0 && filteredRows.length === 0 && (
        <div class={styles.stateBox}>
          <span>Nessuna istantanea corrisponde al filtro selezionato.</span>
        </div>
      )}

      {filteredRows.length > 0 && (
        <div class={styles.timeline}>
          {filteredRows.map(({ item, idx, diffs, isBaseline }) => {
            const rowKey = `${item.ts}-${item.source}-${idx}`;
            const isExternal = item.source === 'external';
            const isWrite = item.source === 'post_write';
            const expanded = Boolean(expandedKeys[rowKey]);
            const ageS = Math.max(0, nowSec.value - item.ts);

            return (
              <article
                key={rowKey}
                class={`${styles.node} ${isExternal ? styles.nodeExternal : isWrite ? styles.nodeWrite : ''}`}
              >
                <div class={styles.nodeHead}>
                  <div class={styles.nodeTimeCluster}>
                    <span class={`${styles.nodeTime} tnum`}>{fmtDateTime(item.ts)}</span>
                    <span class={`${styles.nodeAge} tnum`}>{fmtAge(ageS)}</span>
                  </div>

                  {isExternal ? (
                    <span class={styles.badgeExternal}>TASTIERINO SUL POSTO</span>
                  ) : isWrite ? (
                    <span class={`${styles.badgeSource} ${styles.badgeWrite}`}>
                      Scrittura remota (D0)
                    </span>
                  ) : item.source === 'poll' ? (
                    <span class={styles.badgeSource}>Lettura periodica B2</span>
                  ) : (
                    <span class={styles.badgeSource}>{item.source}</span>
                  )}
                </div>

                {isExternal && diffs.length === 0 && (
                  <p class={styles.noDiffLine} style={{ color: 'var(--risk-caution)' }}>
                    Variazione rilevata fuori dall'app (pannello fisico o modifica sul posto).
                  </p>
                )}

                {diffs.length > 0 ? (
                  <div class={styles.diffList}>
                    {diffs.map((d) => (
                      <div key={d.field} class={styles.diffRow}>
                        <span
                          class={styles.diffLabel}
                          style={d.riskClass ? { color: riskColorVar(d.riskClass) } : undefined}
                        >
                          {d.label}
                        </span>
                        <span class={`${styles.diffValues} tnum`}>
                          <span class={styles.diffBefore}>{d.beforeText}</span>
                          <span aria-hidden="true">→</span>
                          <span class={styles.diffAfter}>{d.afterText}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : isBaseline ? (
                  <p class={styles.noDiffLine}>
                    Prima istantanea B2 registrata in archivio (riferimento iniziale).
                  </p>
                ) : idx + 1 === items.length && nextBefore != null ? (
                  <p class={styles.noDiffLine}>
                    Carica istantanee precedenti per calcolare il confronto con la lettura anteriore.
                  </p>
                ) : (
                  !isExternal && (
                    <p class={styles.noDiffLine}>
                      Nessuna differenza decodificata rispetto all'istantanea precedente.
                    </p>
                  )
                )}

                <div class={styles.nodeFoot}>
                  <button
                    type="button"
                    class={styles.expandBtn}
                    onClick={() => toggleExpand(rowKey)}
                  >
                    {expanded ? 'Nascondi valori B2' : 'Mostra tutti i valori B2'}
                  </button>
                </div>

                {expanded && (
                  <div class={styles.snapshotGrid}>
                    {summarizeDecodedSnapshot(item.decoded).map((cell) => (
                      <div key={cell.key} class={styles.snapshotCell}>
                        <span class={styles.snapshotKey}>{cell.label}</span>
                        <span class={`${styles.snapshotVal} tnum`}>{cell.valueText}</span>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {nextBefore != null && (
        <div class={styles.loadMoreWrap}>
          <button
            type="button"
            class={styles.loadMoreBtn}
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? 'Caricamento…' : 'Carica istantanee precedenti'}
          </button>
        </div>
      )}
    </div>
  );
}
