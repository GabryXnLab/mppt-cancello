import { useEffect, useMemo, useState } from 'preact/hooks';
import { ApiError, dryRunRule, getRuleRuns, replayRule } from '@/core/api/client';
import { fmtDateTime, fmtTime } from '@/core/format';
import { navigate } from '@/core/router';
import { appState, isStale } from '@/core/state/store';
import {
  decisionMeta,
  extractActionIds,
  extractDecision,
  extractHitTs,
  type Replay,
  type Rule,
  type RuleDryRun,
  type Run,
} from './ruleMeta';
import styles from './RuleLabPanel.module.css';

interface RuleLabPanelProps {
  ruleId: string;
  rule: Rule | null;
  offlineDisabled?: boolean;
}

type LabTab = 'dry-run' | 'replay' | 'runs';
type ReplayWindow = '24h' | '7g' | '30g';

const WINDOW_SECONDS: Record<ReplayWindow, number> = {
  '24h': 86400,
  '7g': 7 * 86400,
  '30g': 30 * 86400,
};

const HITS_PAGE_SIZE = 25;

export function RuleLabPanel({ ruleId, rule, offlineDisabled = false }: RuleLabPanelProps) {
  const [tab, setTab] = useState<LabTab>('dry-run');

  // Dry-run
  const [dryBusy, setDryBusy] = useState(false);
  const [dryRes, setDryRes] = useState<RuleDryRun | null>(null);
  const [dryErr, setDryErr] = useState<string | null>(null);

  // Replay
  const [replayWin, setReplayWin] = useState<ReplayWindow>('24h');
  const [replayBusy, setReplayBusy] = useState(false);
  const [replayRes, setReplayRes] = useState<Replay | null>(null);
  const [replayErr, setReplayErr] = useState<string | null>(null);
  const [hitsLimit, setHitsLimit] = useState(HITS_PAGE_SIZE);
  const [hitsFilter, setHitsFilter] = useState<'all' | 'fire' | 'resolve' | 'held'>('all');

  // Giri (runs)
  const [runsBusy, setRunsBusy] = useState(false);
  const [runsList, setRunsList] = useState<Run[] | null>(null);
  const [runsErr, setRunsErr] = useState<string | null>(null);

  const isEventTrigger = rule?.trigger.type === 'event';

  const runDryRun = async () => {
    if (offlineDisabled) return;
    setDryBusy(true);
    setDryErr(null);
    try {
      const res = await dryRunRule(ruleId);
      setDryRes(res);
    } catch (err) {
      setDryErr(err instanceof ApiError ? err.detail : 'Prova a secco non riuscita.');
    } finally {
      setDryBusy(false);
    }
  };

  const runReplay = async (win: ReplayWindow) => {
    if (offlineDisabled) return;
    setReplayBusy(true);
    setReplayErr(null);
    setHitsLimit(HITS_PAGE_SIZE);
    try {
      let res: Replay;
      if (win === '24h') {
        res = await replayRule(ruleId);
      } else {
        // Usa il timestamp del server per restare sincronizzati anche in demo accelerata x600
        let serverNow = appState.value?.sample?.ts ?? dryRes?.at ?? replayRes?.to ?? null;
        if (serverNow == null) {
          const probe = await dryRunRule(ruleId);
          setDryRes(probe);
          serverNow = probe.at;
        }
        const span = WINDOW_SECONDS[win];
        res = await replayRule(ruleId, {
          from: serverNow - span,
          to: serverNow,
        });
      }
      setReplayRes(res);
    } catch (err) {
      setReplayErr(err instanceof ApiError ? err.detail : 'Replay sullo storico non riuscito.');
    } finally {
      setReplayBusy(false);
    }
  };

  const loadRuns = async () => {
    if (offlineDisabled) return;
    setRunsBusy(true);
    setRunsErr(null);
    try {
      const res = await getRuleRuns(ruleId, 50);
      setRunsList(res.items ?? []);
    } catch (err) {
      setRunsErr(err instanceof ApiError ? err.detail : 'Caricamento giri non riuscito.');
    } finally {
      setRunsBusy(false);
    }
  };

  // Carica automaticamente al cambio tab se non ancora caricato
  useEffect(() => {
    if (offlineDisabled) return;
    if (tab === 'runs' && runsList === null && !runsBusy && !runsErr) {
      void loadRuns();
    }
  }, [tab, offlineDisabled]);

  const parsedHits = useMemo(() => {
    if (!replayRes) return [];
    return replayRes.hits
      .map((h) => ({
        ts: extractHitTs(h),
        decision: extractDecision(h),
      }))
      .filter((h): h is { ts: number; decision: string } => h.ts !== null);
  }, [replayRes]);

  const hitCounts = useMemo(() => {
    let fire = 0;
    let resolve = 0;
    let held = 0;
    for (const h of parsedHits) {
      if (h.decision === 'fire') fire += 1;
      else if (h.decision === 'resolve') resolve += 1;
      else if (h.decision === 'held') held += 1;
    }
    return { fire, resolve, held };
  }, [parsedHits]);

  const visibleHits = useMemo(() => {
    const filtered =
      hitsFilter === 'all' ? parsedHits : parsedHits.filter((h) => h.decision === hitsFilter);
    return filtered.slice(-hitsLimit).reverse();
  }, [parsedHits, hitsFilter, hitsLimit]);

  const totalFilteredHits =
    hitsFilter === 'all'
      ? parsedHits.length
      : parsedHits.filter((h) => h.decision === hitsFilter).length;

  return (
    <div class={styles.lab}>
      <div class={styles.tabBar} role="tablist" aria-label="Strumenti verifica regola">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'dry-run'}
          class={`${styles.tabBtn} ${tab === 'dry-run' ? styles.tabBtnActive : ''}`}
          onClick={() => setTab('dry-run')}
        >
          Prova a secco
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'replay'}
          class={`${styles.tabBtn} ${tab === 'replay' ? styles.tabBtnActive : ''}`}
          onClick={() => setTab('replay')}
        >
          Replay storico
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'runs'}
          class={`${styles.tabBtn} ${tab === 'runs' ? styles.tabBtnActive : ''}`}
          onClick={() => setTab('runs')}
        >
          Giri {runsList ? `(${runsList.length})` : ''}
        </button>
      </div>

      <div class={styles.body}>
        {tab === 'dry-run' && (
          <>
            <div class={styles.toolbar}>
              <span class="label-tech">VALUTAZIONE SU STATO CORRENTE (SENZA AZIONI)</span>
              <button
                type="button"
                class={styles.runBtn}
                disabled={dryBusy || offlineDisabled || !rule}
                onClick={() => void runDryRun()}
              >
                {dryBusy ? 'Valutazione…' : 'Esegui prova a secco'}
              </button>
            </div>

            {isStale.value && (
              <div class={styles.warnBox}>
                Dati di telemetria stale o collegamento non online: la prova a secco riflette l’assenza di letture fresche.
              </div>
            )}

            {dryErr && <div class={styles.errorBox}>{dryErr}</div>}

            {!dryRes && !dryErr && (
              <p class={styles.hintText}>
                Simula la regola sullo stato attuale del poller senza aspettare la permanenza{' '}
                <code class="mono">for_s</code> e senza inviare notifiche o comandi.
              </p>
            )}

            {dryRes && (() => {
              const dec = extractDecision(dryRes.decision);
              const meta = decisionMeta(dec);
              return (
                <div class={styles.resultBox}>
                  <div class={styles.decisionRow}>
                    <span class={styles.decisionBadge} style={{ color: meta.colorVar }}>
                      {meta.label}
                    </span>
                    <span class="label-tech tnum">ISTANTE: {fmtDateTime(dryRes.at)}</span>
                  </div>

                  <div class={styles.kvGrid}>
                    <div class={styles.kvCell}>
                      <span class="label-tech">CONDIZIONI AND</span>
                      <span
                        class={styles.kvVal}
                        style={{
                          color: dryRes.conditions_hold ? 'var(--energy-float)' : 'var(--ink-secondary)',
                        }}
                      >
                        {dryRes.conditions_hold ? 'Soddisfatte' : 'Non soddisfatte'}
                      </span>
                    </div>
                    <div class={styles.kvCell}>
                      <span class="label-tech">DECISIONE</span>
                      <span class={`${styles.kvVal} mono`}>{dec}</span>
                    </div>
                    <div class={styles.kvCell}>
                      <span class="label-tech">ORA SERVER</span>
                      <span class={`${styles.kvVal} tnum`}>{fmtTime(dryRes.at)}</span>
                    </div>
                  </div>

                  <p class={styles.hintText}>{meta.desc}</p>
                  {dryRes.note && <div class={styles.warnBox}>Nota server: {dryRes.note}</div>}
                </div>
              );
            })()}
          </>
        )}

        {tab === 'replay' && (
          <>
            <div class={styles.toolbar}>
              <div class={styles.segGroup} role="group" aria-label="Finestra replay">
                {(['24h', '7g', '30g'] as ReplayWindow[]).map((w) => (
                  <button
                    key={w}
                    type="button"
                    class={`${styles.segBtn} ${replayWin === w ? styles.segBtnActive : ''}`}
                    onClick={() => setReplayWin(w)}
                  >
                    {w}
                  </button>
                ))}
              </div>

              <button
                type="button"
                class={styles.runBtn}
                disabled={replayBusy || offlineDisabled || !rule || isEventTrigger}
                onClick={() => void runReplay(replayWin)}
              >
                {replayBusy ? 'Analisi storico…' : `Esegui replay (${replayWin})`}
              </button>
            </div>

            {isEventTrigger && (
              <div class={styles.warnBox}>
                I trigger a evento non si possono rigiocare: l’archivio storico conserva le misure B3 ma non il registro degli eventi istantanei.
              </div>
            )}

            {replayErr && <div class={styles.errorBox}>{replayErr}</div>}

            {!replayRes && !replayErr && !isEventTrigger && (
              <p class={styles.hintText}>
                Ricalcola «quando sarebbe scattata» questa regola sui campioni storici reali nella finestra selezionata.
              </p>
            )}

            {replayRes && (
              <>
                <div class={styles.kvGrid}>
                  <div class={styles.kvCell}>
                    <span class="label-tech">SCATTI (FIRED)</span>
                    <span
                      class={`${styles.kvVal} tnum`}
                      style={{
                        color: replayRes.fired > 0 ? 'var(--energy-float)' : 'var(--ink-primary)',
                      }}
                    >
                      {replayRes.fired}
                    </span>
                  </div>
                  <div class={styles.kvCell}>
                    <span class="label-tech">CAMPIONI LETTI</span>
                    <span class={`${styles.kvVal} tnum`}>{replayRes.samples}</span>
                  </div>
                  <div class={styles.kvCell}>
                    <span class="label-tech">EVENTI TOTALI</span>
                    <span class={`${styles.kvVal} tnum`}>{replayRes.hits.length}</span>
                  </div>
                </div>

                <div class={styles.timelineWrap}>
                  <div class={styles.toolbar}>
                    <span class="label-tech">TIMELINE HITS ({replayWin.toUpperCase()})</span>
                    <div class={styles.legendRow}>
                      <span class={styles.legendItem}>
                        <span class={styles.legendDot} style={{ background: 'var(--energy-float)' }} />
                        <span class="tnum">fire: {hitCounts.fire}</span>
                      </span>
                      <span class={styles.legendItem}>
                        <span class={styles.legendDot} style={{ background: 'var(--energy-absorb)' }} />
                        <span class="tnum">resolve: {hitCounts.resolve}</span>
                      </span>
                      <span class={styles.legendItem}>
                        <span class={styles.legendDot} style={{ background: 'var(--risk-caution)' }} />
                        <span class="tnum">held: {hitCounts.held}</span>
                      </span>
                    </div>
                  </div>

                  <svg
                    class={styles.timelineSvg}
                    viewBox="0 0 600 54"
                    preserveAspectRatio="none"
                    role="img"
                    aria-label={`Timeline replay con ${parsedHits.length} eventi`}
                  >
                    <line x1="0" y1="42" x2="600" y2="42" stroke="rgba(255,255,255,0.2)" stroke-width="1" />
                    <line x1="150" y1="38" x2="150" y2="46" stroke="rgba(255,255,255,0.16)" stroke-width="1" />
                    <line x1="300" y1="36" x2="300" y2="48" stroke="rgba(255,255,255,0.22)" stroke-width="1" />
                    <line x1="450" y1="38" x2="450" y2="46" stroke="rgba(255,255,255,0.16)" stroke-width="1" />
                    {parsedHits.map((h, idx) => {
                      const span = Math.max(1, replayRes.to - replayRes.from);
                      const ratio = Math.min(1, Math.max(0, (h.ts - replayRes.from) / span));
                      const x = 4 + ratio * 592;
                      const stroke =
                        h.decision === 'fire'
                          ? '#34D399'
                          : h.decision === 'resolve'
                            ? '#38BDF8'
                            : '#F59E0B';
                      const y1 = h.decision === 'fire' ? 6 : h.decision === 'resolve' ? 14 : 20;
                      return (
                        <line
                          key={`${h.ts}-${idx}`}
                          x1={x.toFixed(1)}
                          y1={y1}
                          x2={x.toFixed(1)}
                          y2="42"
                          stroke={stroke}
                          stroke-width="2"
                          stroke-opacity="0.9"
                        />
                      );
                    })}
                  </svg>

                  <div class={styles.timelineLabels}>
                    <span class="tnum">{fmtDateTime(replayRes.from)}</span>
                    <span class="tnum">{fmtDateTime(Math.floor((replayRes.from + replayRes.to) / 2))}</span>
                    <span class="tnum">{fmtDateTime(replayRes.to)}</span>
                  </div>
                </div>

                {parsedHits.length === 0 ? (
                  <p class={styles.hintText}>
                    Nessuno scatto rilevato sui {replayRes.samples} campioni della finestra scelta.
                  </p>
                ) : (
                  <>
                    <div class={styles.toolbar}>
                      <div class={styles.segGroup} role="group" aria-label="Filtro hits">
                        {(['all', 'fire', 'resolve', 'held'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            class={`${styles.segBtn} ${hitsFilter === f ? styles.segBtnActive : ''}`}
                            onClick={() => {
                              setHitsFilter(f);
                              setHitsLimit(HITS_PAGE_SIZE);
                            }}
                          >
                            {f === 'all' ? 'Tutti' : f}
                          </button>
                        ))}
                      </div>
                      <span class="label-tech tnum">
                        {visibleHits.length} / {totalFilteredHits}
                      </span>
                    </div>

                    <div class={styles.list}>
                      {visibleHits.map((h, i) => {
                        const meta = decisionMeta(h.decision);
                        return (
                          <div key={`${h.ts}-${i}`} class={styles.listRow}>
                            <span class={`${styles.listTime} tnum`}>{fmtDateTime(h.ts)}</span>
                            <span class={styles.decisionBadge} style={{ color: meta.colorVar }}>
                              {h.decision.toUpperCase()}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {totalFilteredHits > visibleHits.length && (
                      <button
                        type="button"
                        class={styles.moreBtn}
                        onClick={() => setHitsLimit((n) => n + HITS_PAGE_SIZE)}
                      >
                        Mostra altri {Math.min(HITS_PAGE_SIZE, totalFilteredHits - visibleHits.length)}
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}

        {tab === 'runs' && (
          <>
            <div class={styles.toolbar}>
              <span class="label-tech">ULTIMI 50 GIRI REGISTRATI DAL MOTORE</span>
              <button
                type="button"
                class={styles.runBtn}
                disabled={runsBusy || offlineDisabled}
                onClick={() => void loadRuns()}
              >
                {runsBusy ? 'Aggiornamento…' : 'Aggiorna giri'}
              </button>
            </div>

            {runsErr && <div class={styles.errorBox}>{runsErr}</div>}

            {runsList && runsList.length === 0 && (
              <p class={styles.hintText}>
                Nessun giro registrato finora per questa regola (solo scatti, rientri o trattenuti in cooldown vengono archiviati).
              </p>
            )}

            {runsList && runsList.length > 0 && (
              <div class={styles.list}>
                {runsList.map((run) => {
                  const decision = run.decision ?? 'nothing';
                  const meta = decisionMeta(decision);
                  const actionIds = extractActionIds(run.action_ids);
                  return (
                    <div key={run.id} class={styles.listRow}>
                      <div class={styles.listMain}>
                        <div class={styles.listTop}>
                          <span class={`${styles.listTime} tnum`}>{fmtDateTime(run.ts)}</span>
                          <span class={styles.decisionBadge} style={{ color: meta.colorVar }}>
                            {decision.toUpperCase()}
                          </span>
                        </div>
                        {run.detail && <div class={styles.listDetail}>{run.detail}</div>}
                      </div>

                      {actionIds.length > 0 && (
                        <button
                          type="button"
                          class={`${styles.actionLink} tnum`}
                          onClick={() => navigate('/registro')}
                          title="Apri il registro azioni"
                        >
                          Azioni: {actionIds.map((id) => `#${id}`).join(', ')} →
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
