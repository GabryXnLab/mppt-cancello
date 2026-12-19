import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DaySummary, EnergyResponse, EnergyRow } from '@/core/api/types';
import { fmtDuration, fmtWh } from '@/core/format';
import { nowSec } from '@/core/state/store';
import styles from './HistorySection.module.css';
import { PHASE_BAR_SEGMENTS } from './series';
import {
  formatDayLabelIt,
  formatEnergyPeriod,
  formatHm,
  formatShortDate,
  unixToLocalDateStr,
} from './time';

interface EnergyChronographProps {
  tz: string;
  energyBy: 'day' | 'month' | 'year';
  onEnergyByChange: (by: 'day' | 'month' | 'year') => void;
  energyData: EnergyResponse | null;
  energyLoading: boolean;
  energyError: string | null;
  days: DaySummary[];
  daysLoading: boolean;
  daysError: string | null;
  selectedDay: string | null;
  onSelectDay: (dateStr: string) => void;
  isMockEmpty: boolean;
}

function compactWh(wh: number): string {
  if (Math.abs(wh) >= 1000) return `${(wh / 1000).toFixed(1)}k`;
  return `${Math.round(wh)}`;
}

export function EnergyChronograph({
  tz,
  energyBy,
  onEnergyByChange,
  energyData,
  energyLoading,
  energyError,
  days,
  daysLoading,
  daysError,
  selectedDay,
  onSelectDay,
  isMockEmpty,
}: EnergyChronographProps) {
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);
  const [showAllDays, setShowAllDays] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const energyItems: EnergyRow[] = isMockEmpty ? [] : (energyData?.items ?? []);

  // Seleziona automaticamente il periodo più recente quando cambia lista/granularità
  useEffect(() => {
    if (energyItems.length === 0) {
      setSelectedPeriod(null);
      return;
    }
    const last = energyItems[energyItems.length - 1];
    setSelectedPeriod((prev) =>
      prev && energyItems.some((it) => it.period === prev) ? prev : last.period,
    );
    // Scorre a destra per mostrare i periodi più recenti
    if (scrollerRef.current) {
      scrollerRef.current.scrollLeft = scrollerRef.current.scrollWidth;
    }
  }, [energyItems, energyBy]);

  const energyStats = useMemo(() => {
    if (energyItems.length === 0) {
      return { totalWh: 0, avgDayWh: 0, maxWh: 0, totalGapSecs: 0, totalDays: 0 };
    }
    let totalWh = 0;
    let maxWh = 0;
    let totalGapSecs = 0;
    let totalDays = 0;
    for (const item of energyItems) {
      totalWh += item.energy_wh;
      if (item.energy_wh > maxWh) maxWh = item.energy_wh;
      totalGapSecs += item.gap_secs;
      totalDays += item.days;
    }
    return {
      totalWh,
      avgDayWh: totalDays > 0 ? totalWh / totalDays : 0,
      maxWh,
      totalGapSecs,
      totalDays,
    };
  }, [energyItems]);

  const activeEnergyItem = useMemo(
    () => energyItems.find((i) => i.period === selectedPeriod) ?? energyItems[energyItems.length - 1] ?? null,
    [energyItems, selectedPeriod],
  );

  // Giorni ordinati dal più recente al più vecchio per il nastro
  const sortedDaysDesc = useMemo(() => {
    if (isMockEmpty) return [];
    return [...days].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [days, isMockEmpty]);

  const visibleDays = showAllDays ? sortedDaysDesc : sortedDaysDesc.slice(0, 14);

  const todayStr = unixToLocalDateStr(nowSec.value, tz);
  const yesterdayStr = unixToLocalDateStr(nowSec.value - 86400, tz);

  return (
    <section class={styles.subSection} aria-label="Energia e racconto della giornata solare">
      <div class={styles.subHeader}>
        <div>
          <div class="label-tech">BILANCIO ENERGIA &amp; CRONOGRAFO SOLARE</div>
          <h2 class={styles.subTitle}>Produzione ed evoluzione delle giornate</h2>
        </div>
      </div>

      <div class={styles.chronoLayout}>
        {/* Colonna A: Grafico Energia per giorno / mese / anno */}
        <div class={styles.techPanel}>
          <div class={styles.techPanelHead}>
            <span class="label-tech">ENERGIA PRODOTTA</span>
            <div class={styles.segmentedGroup} role="group" aria-label="Raggruppamento energia">
              {(
                [
                  { id: 'day', label: 'Giorno' },
                  { id: 'month', label: 'Mese' },
                  { id: 'year', label: 'Anno' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  class={`${styles.segBtn} ${energyBy === opt.id ? styles.segBtnActive : ''}`}
                  onClick={() => onEnergyByChange(opt.id)}
                  aria-pressed={energyBy === opt.id}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {energyError ? (
            <div class={styles.errorBox}>
              <span>Errore lettura energia: {energyError}</span>
            </div>
          ) : energyLoading && energyItems.length === 0 ? (
            <div class={styles.emptyPanel} style={{ border: 0 }}>
              <span class="label-tech">CARICAMENTO BILANCIO ENERGIA…</span>
            </div>
          ) : energyItems.length === 0 ? (
            <div class={styles.emptyPanel} style={{ border: 0 }}>
              <h3 class={styles.emptyTitle}>Nessun totale energetico ancora consolidato</h3>
              <p class={styles.emptyDesc}>
                I totali per giorno, mese e anno vengono generati al completamento delle giornate
                nell&apos;archivio. L&apos;oscilloscopio sopra mostra comunque tutte le tracce già
                raccolte.
              </p>
            </div>
          ) : (
            <>
              <div class={styles.energyKpiRow}>
                <div class={styles.kpiCell}>
                  <span class="label-tech">TOTALE</span>
                  <span class={`${styles.kpiVal} tnum`} style={{ color: 'var(--energy-solar)' }}>
                    {fmtWh(energyStats.totalWh)}
                  </span>
                </div>
                <div class={styles.kpiCell}>
                  <span class="label-tech">MEDIA / GIORNO</span>
                  <span class={`${styles.kpiVal} tnum`}>{fmtWh(energyStats.avgDayWh)}</span>
                </div>
                <div class={styles.kpiCell}>
                  <span class="label-tech">PICCO</span>
                  <span class={`${styles.kpiVal} tnum`}>{fmtWh(energyStats.maxWh)}</span>
                </div>
                <div class={styles.kpiCell}>
                  <span class="label-tech">BUCHI TOTALI</span>
                  <span
                    class={`${styles.kpiVal} tnum`}
                    style={{
                      color:
                        energyStats.totalGapSecs > 0
                          ? 'var(--risk-caution)'
                          : 'var(--ink-secondary)',
                    }}
                  >
                    {energyStats.totalGapSecs > 0 ? fmtDuration(energyStats.totalGapSecs) : '0 s'}
                  </span>
                </div>
              </div>

              <div class={styles.energyBarsScroller} ref={scrollerRef}>
                <div class={styles.energyBarsTrack}>
                  {energyItems.map((item) => {
                    const pct =
                      energyStats.maxWh > 0
                        ? Math.max(3, Math.round((item.energy_wh / energyStats.maxWh) * 100))
                        : 3;
                    const isSel = activeEnergyItem?.period === item.period;
                    return (
                      <button
                        key={item.period}
                        type="button"
                        class={`${styles.energyBarCol} ${isSel ? styles.energyBarColSelected : ''}`}
                        onClick={() => setSelectedPeriod(item.period)}
                        aria-label={`${formatEnergyPeriod(item.period, energyBy)}: ${fmtWh(item.energy_wh)}`}
                      >
                        <span class={`${styles.energyBarValTop} tnum`}>
                          {compactWh(item.energy_wh)}
                        </span>
                        <div class={styles.energyBarArea}>
                          <div class={styles.energyBarFill} style={{ height: `${pct}%` }}>
                            {item.gap_secs > 0 && (
                              <span
                                class={styles.energyBarGapHat}
                                title={`Lacuna raccolta: ${fmtDuration(item.gap_secs)}`}
                              />
                            )}
                          </div>
                        </div>
                        <span class={`${styles.energyBarLabel} tnum`}>
                          {formatShortDate(item.period)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeEnergyItem && (
                <div class={styles.energyDetailBar}>
                  <div class="tnum">
                    <strong>{formatEnergyPeriod(activeEnergyItem.period, energyBy)}</strong>
                    {' · '}
                    <span style={{ color: 'var(--energy-solar)' }}>
                      {fmtWh(activeEnergyItem.energy_wh)}
                    </span>
                    {' · '}
                    <span>
                      {activeEnergyItem.days}{' '}
                      {activeEnergyItem.days === 1 ? 'giorno' : 'giorni'}
                    </span>
                    {activeEnergyItem.gap_secs > 0 && (
                      <span style={{ color: 'var(--risk-caution)' }}>
                        {' '}
                        · Buco: {fmtDuration(activeEnergyItem.gap_secs)}
                      </span>
                    )}
                  </div>
                  {energyBy === 'day' && (
                    <button
                      type="button"
                      class={styles.inlineActionBtn}
                      onClick={() => onSelectDay(activeEnergyItem.period)}
                    >
                      Apri giorno ↑
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Colonna B: Nastro dei giorni (/history/days) */}
        <div class={styles.techPanel}>
          <div class={styles.techPanelHead}>
            <span class="label-tech">NASTRO DELLE GIORNATE SOLARI</span>
            <span class="label-tech tnum">
              {sortedDaysDesc.length} {sortedDaysDesc.length === 1 ? 'GIORNO' : 'GIORNI'}
            </span>
          </div>

          <div class={styles.phaseLegend}>
            {PHASE_BAR_SEGMENTS.map((seg) => (
              <span key={seg.key} class={styles.legendItem}>
                <span
                  class={styles.phaseSwatch}
                  style={{ backgroundColor: seg.color, opacity: seg.opacity }}
                />
                <span>{seg.label}</span>
              </span>
            ))}
            <span class={styles.legendItem}>
              <span class={styles.legendGap} style={{ width: '9px', height: '9px' }} />
              <span>Buco</span>
            </span>
          </div>

          {daysError ? (
            <div class={styles.errorBox}>
              <span>Errore riepilogo giorni: {daysError}</span>
            </div>
          ) : daysLoading && sortedDaysDesc.length === 0 ? (
            <div class={styles.emptyPanel} style={{ border: 0 }}>
              <span class="label-tech">CARICAMENTO CRONOGRAFO GIORNI…</span>
            </div>
          ) : sortedDaysDesc.length === 0 ? (
            <div class={styles.emptyPanel} style={{ border: 0 }}>
              <h3 class={styles.emptyTitle}>Nessun riepilogo giornaliero disponibile</h3>
              <p class={styles.emptyDesc}>
                Quando il sito completa il primo passaggio di giornata in archivio, ogni giorno
                mostrerà qui la barra proporzionale delle fasi (notte, bulk, assorbimento, float,
                blocchi, stacchi) con click diretto per zoomare l&apos;oscilloscopio.
              </p>
            </div>
          ) : (
            <div class={styles.daysRibbon}>
              {visibleDays.map((d) => {
                const totalCovered =
                  d.secs.night +
                  d.secs.bulk +
                  d.secs.absorb +
                  d.secs.float +
                  d.secs.blocked +
                  d.secs.load_off +
                  d.gap_secs;
                const denom = Math.max(1, totalCovered);
                const isSelected = selectedDay === d.date;
                const isToday = d.date === todayStr;
                const isYesterday = d.date === yesterdayStr;

                return (
                  <button
                    key={d.date}
                    type="button"
                    class={`${styles.dayRow} ${isSelected ? styles.dayRowActive : ''}`}
                    onClick={() => onSelectDay(d.date)}
                  >
                    <div class={styles.dayRowHead}>
                      <div class={styles.dayDateCluster}>
                        <span class={styles.dayDateTitle}>{formatDayLabelIt(d.date)}</span>
                        {isToday && <span class={styles.dayBadge}>OGGI</span>}
                        {isYesterday && <span class={styles.dayBadge}>IERI</span>}
                        {d.secs.load_off > 0 ? (
                          <span class={`${styles.dayBadge} ${styles.dayBadgeCrit}`}>STACCO LOAD</span>
                        ) : d.first_float_ts !== null ? (
                          <span class={`${styles.dayBadge} ${styles.dayBadgeOk}`}>FLOAT OK</span>
                        ) : (
                          <span class={`${styles.dayBadge} ${styles.dayBadgeWarn}`}>NO FLOAT</span>
                        )}
                        {d.gap_secs > 0 && (
                          <span class={`${styles.dayBadge} ${styles.dayBadgeWarn} tnum`}>
                            GAP {fmtDuration(d.gap_secs)}
                          </span>
                        )}
                      </div>

                      <div class={styles.dayEnergyCluster}>
                        <span class={`${styles.dayEnergyVal} tnum`}>{fmtWh(d.energy_wh)}</span>
                        <span class="label-tech">
                          {isSelected ? 'ATTIVO ↑' : 'ZOOM ↑'}
                        </span>
                      </div>
                    </div>

                    {/* Barra proporzionale delle fasi + eventuali buchi */}
                    <div class={styles.dayPhaseBar} aria-hidden="true">
                      {PHASE_BAR_SEGMENTS.map((seg) => {
                        const sec = d.secs[seg.key];
                        if (sec <= 0) return null;
                        const wPct = (sec / denom) * 100;
                        return (
                          <span
                            key={seg.key}
                            style={{
                              width: `${wPct}%`,
                              backgroundColor: seg.color,
                              opacity: seg.opacity,
                              height: '100%',
                            }}
                            title={`${seg.label}: ${fmtDuration(sec)}`}
                          />
                        );
                      })}
                      {d.gap_secs > 0 && (
                        <span
                          style={{
                            width: `${(d.gap_secs / denom) * 100}%`,
                            height: '100%',
                            background:
                              'repeating-linear-gradient(-45deg, rgba(251,113,133,0.35), rgba(251,113,133,0.35) 3px, transparent 3px, transparent 6px)',
                          }}
                          title={`Buco raccolta: ${fmtDuration(d.gap_secs)}`}
                        />
                      )}
                    </div>

                    <div class={`${styles.dayMetricsLine} tnum`}>
                      <span>
                        Batt: {d.batt_min_v.toFixed(2)} → {d.batt_max_v.toFixed(2)} V
                        {d.night_min_v !== null ? ` (notte ${d.night_min_v.toFixed(2)} V)` : ''}
                      </span>
                      <span>
                        1ª carica: {formatHm(d.first_charge_ts, tz)} · Float:{' '}
                        {d.first_float_ts ? formatHm(d.first_float_ts, tz) : 'non raggiunto'}
                      </span>
                      <span>
                        Picco: {d.peak_charge_a.toFixed(1)} A · {d.peak_pv_v.toFixed(1)} V PV
                      </span>
                    </div>
                  </button>
                );
              })}

              {sortedDaysDesc.length > 14 && (
                <button
                  type="button"
                  class={styles.dayShowMoreBtn}
                  onClick={() => setShowAllDays((v) => !v)}
                >
                  {showAllDays
                    ? 'Mostra solo gli ultimi 14 giorni'
                    : `Mostra tutti i ${sortedDaysDesc.length} giorni`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
