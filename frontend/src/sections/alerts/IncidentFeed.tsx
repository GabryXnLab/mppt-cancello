import { fmtAge, fmtDateTime, fmtDuration } from '@/core/format';
import {
  PRIORITY_META,
  PRIORITY_ORDER,
  type AlertApiCapabilities,
  type AlertPriorityFilter,
  type AlertStatusFilter,
  type NormalizedAlert,
} from './alertsData';
import styles from './AlertsSection.module.css';

interface IncidentFeedProps {
  alerts: NormalizedAlert[];
  loading: boolean;
  errorMsg: string | null;
  statusFilter: AlertStatusFilter;
  priorityFilter: AlertPriorityFilter;
  onStatusFilterChange: (next: AlertStatusFilter) => void;
  onPriorityFilterChange: (next: AlertPriorityFilter) => void;
  capabilities: AlertApiCapabilities;
  canAck: boolean;
  ackBusyId: number | null;
  ackErrorById: Record<string, string>;
  onAckAlert: (alert: NormalizedAlert) => void;
  onRetry: () => void;
  nowUnix: number;
  reduceMotion: boolean;
}

export function IncidentFeed({
  alerts,
  loading,
  errorMsg,
  statusFilter,
  priorityFilter,
  onStatusFilterChange,
  onPriorityFilterChange,
  capabilities,
  canAck,
  ackBusyId,
  ackErrorById,
  onAckAlert,
  onRetry,
  nowUnix,
  reduceMotion,
}: IncidentFeedProps) {
  const openCount = alerts.filter((a) => a.state !== 'resolved').length;
  const resolvedCount = alerts.filter((a) => a.state === 'resolved').length;

  const filtered = alerts.filter((a) => {
    if (statusFilter === 'open' && a.state === 'resolved') return false;
    if (statusFilter === 'resolved' && a.state !== 'resolved') return false;
    if (priorityFilter !== 'all' && a.priority !== priorityFilter) return false;
    return true;
  });

  const priorityCounts: Record<string, number> = { all: alerts.length };
  for (const p of PRIORITY_ORDER) {
    priorityCounts[p] = alerts.filter((a) => {
      if (statusFilter === 'open' && a.state === 'resolved') return false;
      if (statusFilter === 'resolved' && a.state !== 'resolved') return false;
      return a.priority === p;
    }).length;
  }

  return (
    <section class={styles.feedPanel} aria-label="Feed radar incidenti">
      <div class={styles.panelHead}>
        <div>
          <div class="label-tech">FEED RADAR · EPISODI</div>
          <h2 class={styles.panelTitle}>Registro incidenti</h2>
        </div>
        <span class={`${styles.countBadge} tnum`}>
          {filtered.length}/{alerts.length}
        </span>
      </div>

      <div class={styles.filterDeck}>
        <div class={styles.filterGroup} role="group" aria-label="Filtra per stato">
          <button
            type="button"
            class={`${styles.filterChip} ${statusFilter === 'all' ? styles.filterChipActive : ''}`}
            aria-pressed={statusFilter === 'all'}
            onClick={() => onStatusFilterChange('all')}
          >
            <span>Tutti</span>
            <span class={`${styles.chipCount} tnum`}>{alerts.length}</span>
          </button>
          <button
            type="button"
            class={`${styles.filterChip} ${statusFilter === 'open' ? styles.filterChipActive : ''}`}
            aria-pressed={statusFilter === 'open'}
            onClick={() => onStatusFilterChange('open')}
          >
            <span>Aperti</span>
            <span class={`${styles.chipCount} tnum`}>{openCount}</span>
          </button>
          <button
            type="button"
            class={`${styles.filterChip} ${statusFilter === 'resolved' ? styles.filterChipActive : ''}`}
            aria-pressed={statusFilter === 'resolved'}
            onClick={() => onStatusFilterChange('resolved')}
          >
            <span>Rientrati</span>
            <span class={`${styles.chipCount} tnum`}>{resolvedCount}</span>
          </button>
        </div>

        <div class={styles.filterGroup} role="group" aria-label="Filtra per priorità">
          <button
            type="button"
            class={`${styles.filterChip} ${priorityFilter === 'all' ? styles.filterChipActive : ''}`}
            aria-pressed={priorityFilter === 'all'}
            onClick={() => onPriorityFilterChange('all')}
          >
            <span>Tutte le priorità</span>
          </button>
          {PRIORITY_ORDER.map((prio) => {
            const meta = PRIORITY_META[prio];
            const active = priorityFilter === prio;
            const count = priorityCounts[prio] ?? 0;
            return (
              <button
                key={prio}
                type="button"
                class={`${styles.filterChip} ${active ? styles.filterChipActive : ''}`}
                aria-pressed={active}
                onClick={() => onPriorityFilterChange(active ? 'all' : prio)}
                title={`Priorità ${meta.label} (${prio})`}
              >
                <span
                  class={styles.prioDot}
                  style={{ backgroundColor: meta.colorVar }}
                  aria-hidden="true"
                />
                <span>{meta.label}</span>
                {count > 0 && <span class={`${styles.chipCount} tnum`}>{count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {loading && alerts.length === 0 ? (
        <div class={`${styles.skeletonList} ${reduceMotion ? styles.noMotion : ''}`} aria-busy="true">
          <div class={styles.skeletonRow}>
            <div class={styles.skeletonBar} />
            <div class={styles.skeletonContent}>
              <div class={styles.skeletonLineShort} />
              <div class={styles.skeletonLineLong} />
              <div class={styles.skeletonLineMed} />
            </div>
          </div>
          <div class={styles.skeletonRow}>
            <div class={styles.skeletonBar} />
            <div class={styles.skeletonContent}>
              <div class={styles.skeletonLineShort} />
              <div class={styles.skeletonLineLong} />
            </div>
          </div>
        </div>
      ) : errorMsg && alerts.length === 0 ? (
        <div class={styles.stateBox} role="alert">
          <div class="label-tech" style={{ color: 'var(--risk-critical)' }}>
            ERRORE LETTURA AVVISI
          </div>
          <p class={styles.stateTitle}>Impossibile caricare il feed incidenti</p>
          <p class={styles.stateBody}>{errorMsg}</p>
          <button type="button" class={styles.actionBtn} onClick={onRetry}>
            Riprova
          </button>
        </div>
      ) : alerts.length === 0 ? (
        <div class={styles.calmState}>
          <div class={styles.calmMarker} aria-hidden="true">
            <span class={styles.calmRing} />
            <span class={styles.calmDot} />
          </div>
          <div class={styles.calmText}>
            <div class="label-tech" style={{ color: 'var(--energy-float)' }}>
              STATO RADAR · NOMINALE
            </div>
            <p class={styles.calmTitle}>Nessun incidente attivo — sistema nominale</p>
            <p class={styles.calmDesc}>
              Nessun episodio aperto o nello storico recente. Regole di soglia e notifiche sorvegliano batteria,
              collegamento Elfin e allarmi del regolatore.
            </p>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div class={styles.calmState}>
          <div class={styles.calmMarker} aria-hidden="true">
            <span class={styles.calmRing} />
            <span class={styles.calmDot} />
          </div>
          <div class={styles.calmText}>
            <div class="label-tech">
              {statusFilter === 'open' && priorityFilter === 'all'
                ? 'STATO RADAR · NOMINALE'
                : 'FILTRO CORRENTE'}
            </div>
            <p class={styles.calmTitle}>
              {statusFilter === 'open' && priorityFilter === 'all'
                ? 'Nessun incidente attivo — sistema nominale'
                : 'Nessun episodio corrisponde ai filtri selezionati'}
            </p>
            <p class={styles.calmDesc}>
              {statusFilter === 'open' && priorityFilter === 'all' && resolvedCount > 0
                ? `Sono presenti ${resolvedCount} episodi già rientrati nello storico.`
                : 'Prova a reimpostare stato o priorità per visualizzare tutti gli episodi registrati.'}
            </p>
            <div class={styles.calmActions}>
              <button
                type="button"
                class={styles.secondaryBtn}
                onClick={() => {
                  onStatusFilterChange('all');
                  onPriorityFilterChange('all');
                }}
              >
                Mostra tutti ({alerts.length})
              </button>
            </div>
          </div>
        </div>
      ) : (
        <ul class={styles.incidentList}>
          {filtered.map((alert) => {
            const meta = PRIORITY_META[alert.priority];
            const isOpen = alert.state === 'open';
            const isAcked = alert.state === 'acked';
            const isResolved = alert.state === 'resolved';
            const durationS =
              alert.openedAt !== null && alert.resolvedAt !== null && alert.resolvedAt >= alert.openedAt
                ? alert.resolvedAt - alert.openedAt
                : null;
            const isBusy = alert.id !== null && ackBusyId === alert.id;
            const rowErr = ackErrorById[alert.uid];

            return (
              <li
                key={alert.uid}
                class={`${styles.incidentItem} ${isResolved ? styles.incidentResolved : ''}`}
              >
                <div
                  class={styles.severityBar}
                  style={{ backgroundColor: meta.colorVar }}
                  aria-hidden="true"
                />

                <div class={styles.incidentBody}>
                  <div class={styles.incidentTop}>
                    <div class={styles.badgeCluster}>
                      <span
                        class={`${styles.stateBadge} ${
                          isOpen
                            ? styles.stateBadgeOpen
                            : isAcked
                              ? styles.stateBadgeAcked
                              : styles.stateBadgeResolved
                        }`}
                        style={
                          isOpen
                            ? {
                                color: meta.colorVar,
                                borderColor: meta.colorVar,
                                backgroundColor: meta.dimVar,
                              }
                            : undefined
                        }
                      >
                        {isOpen ? 'APERTO' : isAcked ? 'PRESO IN CARICO' : 'RIENTRATO'}
                      </span>

                      <span
                        class={`${styles.prioTag} mono`}
                        style={{ color: isResolved ? 'var(--ink-secondary)' : meta.colorVar }}
                      >
                        {meta.shortLabel}
                      </span>

                      <span class={`${styles.keyTag} mono`}>{alert.key}</span>
                    </div>

                    {alert.id !== null && (
                      <span class={`${styles.idTag} tnum`}>#{alert.id}</span>
                    )}
                  </div>

                  <h3 class={styles.incidentTitle}>{alert.title}</h3>
                  {alert.body && <p class={styles.incidentDesc}>{alert.body}</p>}

                  <dl class={styles.incidentMetaGrid}>
                    <div class={styles.metaCell}>
                      <dt class="label-tech">Aperto</dt>
                      <dd class={`${styles.metaVal} tnum`}>
                        {alert.openedAt !== null ? (
                          <>
                            <span>{fmtDateTime(alert.openedAt)}</span>
                            <span class={styles.metaSub}>
                              {fmtAge(Math.max(0, nowUnix - alert.openedAt))}
                            </span>
                          </>
                        ) : (
                          <span>{alert.fromLiveState ? 'In corso (live)' : '—'}</span>
                        )}
                      </dd>
                    </div>

                    {isResolved ? (
                      <div class={styles.metaCell}>
                        <dt class="label-tech">Rientrato</dt>
                        <dd class={`${styles.metaVal} tnum`}>
                          {alert.resolvedAt !== null ? (
                            <>
                              <span>{fmtDateTime(alert.resolvedAt)}</span>
                              {durationS !== null && (
                                <span class={styles.metaSub}>durata {fmtDuration(durationS)}</span>
                              )}
                            </>
                          ) : (
                            <span>—</span>
                          )}
                        </dd>
                      </div>
                    ) : (
                      <div class={styles.metaCell}>
                        <dt class="label-tech">Stato rientro</dt>
                        <dd class={`${styles.metaVal} tnum`}>
                          <span>In attesa di rientro</span>
                        </dd>
                      </div>
                    )}

                    <div class={styles.metaCell}>
                      <dt class="label-tech">Ultimo invio</dt>
                      <dd class={`${styles.metaVal} tnum`}>
                        {alert.lastSent !== null ? (
                          <>
                            <span>{fmtDateTime(alert.lastSent)}</span>
                            <span class={styles.metaSub}>
                              {fmtAge(Math.max(0, nowUnix - alert.lastSent))}
                            </span>
                          </>
                        ) : (
                          <span>—</span>
                        )}
                      </dd>
                    </div>

                    <div class={styles.metaCell}>
                      <dt class="label-tech">Ripetizioni / Soppressi</dt>
                      <dd class={`${styles.metaVal} tnum`}>
                        <span>
                          {alert.repeats} {alert.repeats === 1 ? 'invio' : 'invii'}
                        </span>
                        <span
                          class={
                            alert.suppressed > 0 ? styles.suppressedHighlight : styles.metaSub
                          }
                        >
                          {alert.suppressed} {alert.suppressed === 1 ? 'soppresso' : 'soppressi'}
                        </span>
                      </dd>
                    </div>
                  </dl>

                  {!isResolved && (
                    <div class={styles.incidentFooter}>
                      {capabilities.ackSupported && alert.id !== null ? (
                        isAcked ? (
                          <span class={styles.ackDoneNote}>
                            Preso in carico
                            {alert.ackedAt !== null ? ` il ${fmtDateTime(alert.ackedAt)}` : ''}
                            {alert.ackedBy ? ` da ${alert.ackedBy}` : ''}
                          </span>
                        ) : canAck ? (
                          <button
                            type="button"
                            class={styles.ackBtn}
                            onClick={() => onAckAlert(alert)}
                            disabled={isBusy}
                          >
                            {isBusy ? 'Confermo…' : 'Conferma presa in carico'}
                          </button>
                        ) : (
                          <span class={styles.pendingFeatureNote}>
                            Presa in carico riservata a Operatore/Admin
                          </span>
                        )
                      ) : (
                        <span class={styles.pendingFeatureNote}>
                          <span class={styles.pendingDot} aria-hidden="true" />
                          Presa in carico in arrivo con be-78
                        </span>
                      )}

                      {rowErr && (
                        <span class={styles.inlineError} role="alert">
                          {rowErr}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
