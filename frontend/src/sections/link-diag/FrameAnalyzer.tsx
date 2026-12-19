import { useMemo, useState } from 'preact/hooks';
import type { Schemas } from '@/core/api/types';
import { fmtTime } from '@/core/format';
import {
  describeFrame,
  formatFrameTimeMs,
  outcomeMeta,
  splitHexBytes,
} from './linkDiagData';
import styles from './LinkDiagSection.module.css';

export type DirFilter = 'all' | 'tx' | 'rx';
export type OutcomeFilter = 'all' | 'ok' | 'timeout' | 'checksum' | 'resync';

interface FrameAnalyzerProps {
  frames: Schemas['Frame'][];
  tz: string;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  lastFetchedSec: number | null;
  autoRefresh: boolean;
  canSendToRaw: boolean;
  stale: boolean;
  onToggleAutoRefresh: () => void;
  onRefresh: () => void;
  onCopyToRaw?: (bytes: string[]) => void;
}

export function FrameAnalyzer({
  frames,
  tz,
  loading,
  refreshing,
  error,
  lastFetchedSec,
  autoRefresh,
  canSendToRaw,
  stale,
  onToggleAutoRefresh,
  onRefresh,
  onCopyToRaw,
}: FrameAnalyzerProps) {
  const [dirFilter, setDirFilter] = useState<DirFilter>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [newestFirst, setNewestFirst] = useState<boolean>(true);
  const [showAll, setShowAll] = useState<boolean>(false);

  const counts = useMemo(() => {
    let tx = 0;
    let rx = 0;
    let ok = 0;
    let timeout = 0;
    let checksum = 0;
    let resync = 0;
    for (const f of frames) {
      if (f.dir === 'tx') tx += 1;
      else if (f.dir === 'rx') rx += 1;
      if (f.outcome === 'ok') ok += 1;
      else if (f.outcome === 'timeout') timeout += 1;
      else if (f.outcome === 'checksum') checksum += 1;
      else if (f.outcome === 'resync') resync += 1;
    }
    return { total: frames.length, tx, rx, ok, timeout, checksum, resync };
  }, [frames]);

  const filtered = useMemo(() => {
    const out = frames.filter((f) => {
      if (dirFilter !== 'all' && f.dir !== dirFilter) return false;
      if (outcomeFilter !== 'all' && f.outcome !== outcomeFilter) return false;
      return true;
    });
    return newestFirst ? [...out].reverse() : out;
  }, [frames, dirFilter, outcomeFilter, newestFirst]);

  return (
    <section
      class={`${styles.analyzerPanel} ${stale ? styles.panelStale : ''}`}
      aria-label="Analizzatore Live Frame RS485"
    >
      <header class={styles.analyzerHeader}>
        <div class={styles.analyzerTitleWrap}>
          <div class={styles.kickerLine}>
            <span class="label-tech">ANALIZZATORE BUS RS485 · ULTIMI {frames.length}/80</span>
            {lastFetchedSec && (
              <span class={`${styles.metaTime} tnum`}>
                Letto {fmtTime(lastFetchedSec)}
              </span>
            )}
          </div>
          <h2 class={styles.panelTitle}>Flusso frame TX / RX</h2>
        </div>

        <div class={styles.analyzerControls}>
          <button
            type="button"
            class={`${styles.toggleBtn} ${autoRefresh ? styles.toggleBtnActive : ''}`}
            onClick={onToggleAutoRefresh}
            aria-pressed={autoRefresh}
          >
            <span class={`${styles.autoDot} ${autoRefresh ? styles.autoDotOn : ''}`} />
            <span class="mono">Auto 3s</span>
          </button>

          <button
            type="button"
            class={styles.actionBtn}
            onClick={() => setNewestFirst((v) => !v)}
            title="Cambia ordine cronologico"
          >
            <span class="mono">{newestFirst ? '↓ Recenti' : '↑ Cronologico'}</span>
          </button>

          <button
            type="button"
            class={styles.actionBtn}
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? 'Aggiorno…' : 'Aggiorna'}
          </button>
        </div>
      </header>

      {/* Barra filtri direzione ed esito */}
      <div class={styles.filterBar}>
        <div class={styles.filterGroup} role="group" aria-label="Filtro direzione">
          {(
            [
              { id: 'all', label: `Tutte (${counts.total})`, tone: '' },
              { id: 'tx', label: `TX (${counts.tx})`, tone: 'var(--energy-absorb)' },
              { id: 'rx', label: `RX (${counts.rx})`, tone: 'var(--energy-night)' },
            ] as const
          ).map((item) => {
            const active = dirFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                class={`${styles.filterChip} ${active ? styles.filterChipActive : ''}`}
                style={active && item.tone ? ({ borderColor: item.tone, color: item.tone } as Record<string, string>) : undefined}
                onClick={() => setDirFilter(item.id)}
              >
                <span class="tnum">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div class={styles.filterGroup} role="group" aria-label="Filtro esito">
          {(
            [
              { id: 'all', label: 'Tutti', count: counts.total, tone: '' },
              { id: 'ok', label: 'OK', count: counts.ok, tone: 'var(--energy-float)' },
              { id: 'timeout', label: 'Timeout', count: counts.timeout, tone: 'var(--risk-caution)' },
              { id: 'checksum', label: 'Checksum', count: counts.checksum, tone: 'var(--risk-danger)' },
              { id: 'resync', label: 'Resync', count: counts.resync, tone: 'var(--risk-critical)' },
            ] as const
          ).map((item) => {
            const active = outcomeFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                class={`${styles.filterChip} ${active ? styles.filterChipActive : ''}`}
                style={active && item.tone ? ({ borderColor: item.tone, color: item.tone } as Record<string, string>) : undefined}
                onClick={() => setOutcomeFilter(item.id)}
              >
                <span class="tnum">
                  {item.label} ({item.count})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div class={`${styles.noticeStrip} ${styles.noticeDanger}`}>
          <span class="mono">{error}</span>
        </div>
      )}

      {loading && frames.length === 0 ? (
        <div class={styles.emptyAnalyzer}>
          <span class="label-tech">LETTURA ANELLO FRAME RS485…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div class={styles.emptyAnalyzer}>
          <span class="label-tech">
            {frames.length === 0
              ? 'NESSUN FRAME CATTURATO NELL’ANELLO'
              : 'NESSUN FRAME CORRISPONDE AI FILTRI'}
          </span>
          {(dirFilter !== 'all' || outcomeFilter !== 'all') && (
            <button
              type="button"
              class={styles.miniBtn}
              onClick={() => {
                setDirFilter('all');
                setOutcomeFilter('all');
              }}
            >
              Azzera filtri
            </button>
          )}
        </div>
      ) : (
        <>
          <div class={styles.frameStream} role="list">
            {(showAll ? filtered : filtered.slice(0, 24)).map((frame, idx) => {
              const bytes = splitHexBytes(frame.hex);
              const info = describeFrame(bytes, frame.dir, frame.outcome);
              const outInfo = outcomeMeta(frame.outcome);
              const isTx = frame.dir === 'tx';
              const dirTone = isTx ? 'var(--energy-absorb)' : 'var(--energy-night)';
              const isRawCopyable = canSendToRaw && isTx && bytes.length === 8 && onCopyToRaw;
              const headGroup = bytes.slice(0, 2).join(' ');
              const hasChk = bytes.length >= 8;
              const payloadGroup = (hasChk ? bytes.slice(2, -1) : bytes.slice(2)).join(' ');
              const chkByte = hasChk ? bytes[bytes.length - 1] : '';

              return (
                <article
                  key={`${frame.unix_ms}-${frame.dir}-${idx}`}
                  class={`${styles.frameRow} ${frame.outcome !== 'ok' ? styles.frameRowAlert : ''}`}
                  role="listitem"
                >
                  <div class={styles.frameMetaLine}>
                    <div class={styles.frameLeftMeta}>
                      <span class={`${styles.frameTime} tnum`}>
                        {formatFrameTimeMs(frame.unix_ms, tz)}
                      </span>
                      <span
                        class={`${styles.dirBadge} mono`}
                        style={{ color: dirTone, borderColor: dirTone }}
                      >
                        {isTx ? 'TX →' : '← RX'}
                      </span>
                      <span class={`${styles.protoTag} mono`}>{info.tag}</span>
                      <span class={styles.protoDetail}>{info.detail}</span>
                    </div>

                    <div class={styles.frameRightMeta}>
                      <span class={`${styles.lenTag} tnum`}>{bytes.length} B</span>
                      <span
                        class={`${styles.outcomeBadge} mono`}
                        style={{ color: outInfo.tone, borderColor: outInfo.tone }}
                      >
                        {outInfo.shortLabel}
                      </span>
                      {isRawCopyable && (
                        <button
                          type="button"
                          class={styles.copyRawBtn}
                          onClick={() => onCopyToRaw(bytes)}
                          title="Carica questi 8 byte nella Console RAW"
                        >
                          → RAW
                        </button>
                      )}
                    </div>
                  </div>

                  {bytes.length > 0 ? (
                    <div class={styles.hexByteGrid}>
                      {headGroup && (
                        <span class={`${styles.hexCell} ${styles.hexCellHead} tnum`} title="Indirizzo + Comando">
                          {headGroup}
                        </span>
                      )}
                      {payloadGroup && (
                        <span class={`${styles.hexCell} tnum`} title="Payload dati">
                          {payloadGroup}
                        </span>
                      )}
                      {chkByte && (
                        <span class={`${styles.hexCell} ${styles.hexCellChk} tnum`} title="Checksum">
                          {chkByte}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div class={`${styles.emptyHexLine} mono`}>
                      [nessun byte ricevuto sul bus]
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {filtered.length > 24 && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: '10px' }}>
              <button
                type="button"
                class={styles.actionBtn}
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll
                  ? 'Mostra solo ultimi 24 frame'
                  : `Mostra tutti i ${filtered.length} frame`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
