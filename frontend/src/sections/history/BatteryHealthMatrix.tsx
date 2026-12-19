import { useCallback, useEffect, useMemo, useRef } from 'preact/hooks';
import type { DaySummary, SettingsValuesDecoded } from '@/core/api/types';
import { fmtDuration, fmtV } from '@/core/format';
import { syncCanvasSize } from './canvasUtils';
import styles from './HistorySection.module.css';
import { formatDayLabelIt, formatShortDate } from './time';

interface BatteryHealthMatrixProps {
  days: DaySummary[];
  settings: SettingsValuesDecoded | null | undefined;
  isMockEmpty: boolean;
  onSelectDay: (dateStr: string) => void;
}

function qualitativeRestState(v: number, cutoffV: number | null): {
  label: string;
  color: string;
} {
  if (cutoffV !== null && v <= cutoffV + 0.35) {
    return { label: 'Critico (vicino a stacco)', color: 'var(--risk-critical)' };
  }
  if (v < 12.0) {
    return { label: 'Basso (sotto 12.0 V)', color: 'var(--risk-danger)' };
  }
  if (v < 12.35) {
    return { label: 'Discreto / scarico parziale', color: 'var(--risk-caution)' };
  }
  return { label: 'Buono (riposo gel sano)', color: 'var(--energy-float)' };
}

export function BatteryHealthMatrix({
  days,
  settings,
  isMockEmpty,
  onSelectDay,
}: BatteryHealthMatrixProps) {
  const effectiveDays = useMemo(() => (isMockEmpty ? [] : days), [days, isMockEmpty]);

  const cutoffV = typeof settings?.cutoff_cv === 'number' ? settings.cutoff_cv / 100 : null;
  const reconnectV = typeof settings?.reconnect_cv === 'number' ? settings.reconnect_cv / 100 : null;
  const floatV = typeof settings?.float_cv === 'number' ? settings.float_cv / 100 : null;

  const stats = useMemo(() => {
    const total = effectiveDays.length;
    let noFloatDays = 0;
    let loadOffDays = 0;
    let loadOffTotalSecs = 0;
    let toFloatSum = 0;
    let toFloatCount = 0;
    let minNightV: number | null = null;
    let minNightDate: string | null = null;
    let latestNightV: number | null = null;
    let latestNightDate: string | null = null;

    for (const d of effectiveDays) {
      if (d.first_float_ts === null) noFloatDays++;
      if (d.secs.load_off > 0) {
        loadOffDays++;
        loadOffTotalSecs += d.secs.load_off;
      }
      if (
        d.first_charge_ts !== null &&
        d.first_float_ts !== null &&
        d.first_float_ts >= d.first_charge_ts
      ) {
        toFloatSum += d.first_float_ts - d.first_charge_ts;
        toFloatCount++;
      }
      if (d.night_min_v !== null && !Number.isNaN(d.night_min_v)) {
        if (minNightV === null || d.night_min_v < minNightV) {
          minNightV = d.night_min_v;
          minNightDate = d.date;
        }
        latestNightV = d.night_min_v;
        latestNightDate = d.date;
      }
    }

    const avgToFloatSec = toFloatCount > 0 ? Math.round(toFloatSum / toFloatCount) : null;
    const minMargin = minNightV !== null && cutoffV !== null ? minNightV - cutoffV : null;

    return {
      total,
      noFloatDays,
      loadOffDays,
      loadOffTotalSecs,
      avgToFloatSec,
      toFloatCount,
      minNightV,
      minNightDate,
      minMargin,
      latestNightV,
      latestNightDate,
    };
  }, [effectiveDays, cutoffV]);

  const nightPoints = useMemo(
    () => effectiveDays.filter((d) => d.night_min_v !== null),
    [effectiveDays],
  );

  // Canvas per minimo notturno
  const boxRef = useRef<HTMLDivElement | null>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const hoverIdxRef = useRef<number | null>(null);
  const hoverTextRef = useRef<HTMLElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const layoutGeom = useMemo(() => {
    const vals: number[] = [];
    for (const d of effectiveDays) {
      if (d.night_min_v !== null) vals.push(d.night_min_v);
    }
    if (cutoffV !== null) vals.push(cutoffV);
    if (reconnectV !== null) vals.push(reconnectV);

    let yMin = vals.length > 0 ? Math.min(...vals) : 10.2;
    let yMax = vals.length > 0 ? Math.max(...vals) : 13.5;
    if (yMax - yMin < 1.0) {
      const mid = (yMin + yMax) / 2;
      yMin = mid - 0.5;
      yMax = mid + 0.5;
    } else {
      const pad = (yMax - yMin) * 0.14;
      yMin -= pad;
      yMax += pad;
    }
    return { yMin, yMax, padLeft: 44, padRight: 16, padTop: 18, padBottom: 24 };
  }, [effectiveDays, cutoffV, reconnectV]);

  const updateReadout = useCallback(
    (idx: number | null) => {
      const el = hoverTextRef.current;
      if (!el) return;
      if (idx === null || !effectiveDays[idx]) {
        el.textContent =
          nightPoints.length > 0
            ? 'Tocca un punto notturno per vedere margine su stacco e aprire il giorno'
            : 'In attesa della prima notte consolidata';
        return;
      }
      const d = effectiveDays[idx];
      if (d.night_min_v === null) {
        el.textContent = `${formatDayLabelIt(d.date)} · Minimo notturno non disponibile`;
        return;
      }
      const marginTxt =
        cutoffV !== null
          ? ` · margine ${(d.night_min_v - cutoffV >= 0 ? '+' : '')}${(d.night_min_v - cutoffV).toFixed(2)} V su stacco`
          : '';
      el.textContent = `${formatDayLabelIt(d.date)} · Minimo notte: ${d.night_min_v.toFixed(2)} V${marginTxt}`;
    },
    [effectiveDays, nightPoints.length, cutoffV],
  );

  const drawNightBase = useCallback(() => {
    const canvas = baseRef.current;
    const { width, height } = sizeRef.current;
    if (!canvas || width <= 0 || height <= 0 || effectiveDays.length === 0) return;

    const synced = syncCanvasSize(canvas, width, height);
    if (!synced) return;
    const { ctx } = synced;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#050506';
    ctx.fillRect(0, 0, width, height);

    const { yMin, yMax, padLeft, padRight, padTop, padBottom } = layoutGeom;
    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);
    const plotBottom = padTop + plotH;
    const plotRight = padLeft + plotW;

    const idxToX = (i: number) =>
      effectiveDays.length === 1
        ? padLeft + plotW / 2
        : padLeft + (i / (effectiveDays.length - 1)) * plotW;
    const valToY = (v: number) => {
      const ratio = (v - yMin) / Math.max(1e-6, yMax - yMin);
      return plotBottom - ratio * plotH;
    };

    // Griglia orizzontale
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 3; i++) {
      const y = Math.round(padTop + (plotH * i) / 3) + 0.5;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(plotRight, y);
    }
    ctx.stroke();

    // Zona pericolosa sotto stacco
    if (cutoffV !== null && cutoffV >= yMin && cutoffV <= yMax) {
      const yCut = valToY(cutoffV);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.09)';
      ctx.fillRect(padLeft, yCut, plotW, Math.max(0, plotBottom - yCut));

      ctx.save();
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(yCut) + 0.5);
      ctx.lineTo(plotRight, Math.round(yCut) + 0.5);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#EF4444';
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`STACCO ${cutoffV.toFixed(2)}V`, padLeft + 4, yCut - 2);
    }

    // Linea riaggancio di riferimento
    if (reconnectV !== null && reconnectV >= yMin && reconnectV <= yMax) {
      const yRec = valToY(reconnectV);
      ctx.save();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(yRec) + 0.5);
      ctx.lineTo(plotRight, Math.round(yRec) + 0.5);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#F59E0B';
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`RIAGGANCIO ${reconnectV.toFixed(2)}V`, plotRight - 4, yRec - 2);
    }

    // Spezzata night_min_v (interrotta sui null!)
    ctx.save();
    ctx.strokeStyle = '#818CF8';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    let inSeg = false;
    ctx.beginPath();
    for (let i = 0; i < effectiveDays.length; i++) {
      const v = effectiveDays[i].night_min_v;
      if (v === null || Number.isNaN(v)) {
        inSeg = false;
        continue;
      }
      const x = idxToX(i);
      const y = valToY(v);
      if (!inSeg) {
        ctx.moveTo(x, y);
        inSeg = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Punti colorati per livello di rischio rispetto a stacco/riaggancio
    for (let i = 0; i < effectiveDays.length; i++) {
      const v = effectiveDays[i].night_min_v;
      if (v === null || Number.isNaN(v)) continue;
      const x = idxToX(i);
      const y = valToY(v);
      let color = '#34D399';
      if (cutoffV !== null && v <= cutoffV + 0.35) color = '#EF4444';
      else if ((reconnectV !== null && v <= reconnectV) || v < 12.1) color = '#F59E0B';

      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#050506';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    // Etichette asse Y
    ctx.fillStyle = '#9BA1AE';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) {
      const ratio = 1 - i / 3;
      const val = yMin + ratio * (yMax - yMin);
      const y = padTop + (plotH * i) / 3;
      ctx.fillText(val.toFixed(1), padLeft - 6, y);
    }

    // Etichette asse X (prima, metà, ultima)
    ctx.textBaseline = 'top';
    const xIndices =
      effectiveDays.length === 1
        ? [0]
        : effectiveDays.length <= 3
          ? effectiveDays.map((_, idx) => idx)
          : [0, Math.floor((effectiveDays.length - 1) / 2), effectiveDays.length - 1];
    for (const idx of xIndices) {
      const x = idxToX(idx);
      ctx.textAlign =
        effectiveDays.length === 1
          ? 'center'
          : idx === 0
            ? 'left'
            : idx === effectiveDays.length - 1
              ? 'right'
              : 'center';
      ctx.fillText(formatShortDate(effectiveDays[idx].date), x, plotBottom + 6);
    }
  }, [effectiveDays, layoutGeom, cutoffV, reconnectV]);

  const drawNightOverlay = useCallback(() => {
    const canvas = overlayRef.current;
    const { width, height } = sizeRef.current;
    if (!canvas || width <= 0 || height <= 0) return;

    const synced = syncCanvasSize(canvas, width, height);
    if (!synced) return;
    const { ctx } = synced;
    ctx.clearRect(0, 0, width, height);

    const idx = hoverIdxRef.current;
    if (idx === null || !effectiveDays[idx]) {
      updateReadout(null);
      return;
    }

    const { yMin, yMax, padLeft, padRight, padTop, padBottom } = layoutGeom;
    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);
    const plotBottom = padTop + plotH;
    const x =
      effectiveDays.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (effectiveDays.length - 1)) * plotW;

    ctx.save();
    ctx.strokeStyle = 'rgba(246, 247, 250, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, padTop);
    ctx.lineTo(Math.round(x) + 0.5, plotBottom);
    ctx.stroke();

    const v = effectiveDays[idx].night_min_v;
    if (v !== null && !Number.isNaN(v)) {
      const ratio = (v - yMin) / Math.max(1e-6, yMax - yMin);
      const y = plotBottom - ratio * plotH;
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#F6F7FA';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
    updateReadout(idx);
  }, [effectiveDays, layoutGeom, updateReadout]);

  useEffect(() => {
    drawNightBase();
    drawNightOverlay();
  }, [drawNightBase, drawNightOverlay]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onSize = () => {
      const r = box.getBoundingClientRect();
      sizeRef.current = { width: r.width, height: r.height };
      drawNightBase();
      drawNightOverlay();
    };
    onSize();
    const ro = new ResizeObserver(onSize);
    ro.observe(box);
    return () => {
      ro.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [drawNightBase, drawNightOverlay]);

  const pickIndexFromClientX = (clientX: number): number | null => {
    const box = boxRef.current;
    if (!box || effectiveDays.length === 0) return null;
    const rect = box.getBoundingClientRect();
    const lx = clientX - rect.left;
    const { padLeft, padRight } = layoutGeom;
    const plotW = Math.max(10, rect.width - padLeft - padRight);
    const ratio = Math.max(0, Math.min(1, (lx - padLeft) / plotW));
    return Math.round(ratio * (effectiveDays.length - 1));
  };

  const scheduleOverlay = () => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      drawNightOverlay();
    });
  };

  const handlePointer = (e: PointerEvent) => {
    const idx = pickIndexFromClientX(e.clientX);
    if (idx === null) return;
    hoverIdxRef.current = idx;
    scheduleOverlay();
  };

  const handleClick = (e: MouseEvent) => {
    const idx = pickIndexFromClientX(e.clientX);
    if (idx !== null && effectiveDays[idx]) {
      onSelectDay(effectiveDays[idx].date);
    }
  };

  const handleLeave = () => {
    hoverIdxRef.current = null;
    scheduleOverlay();
  };

  const latestEst =
    stats.latestNightV !== null ? qualitativeRestState(stats.latestNightV, cutoffV) : null;

  return (
    <section class={styles.subSection} aria-label="Salute della batteria">
      <div class={styles.subHeader}>
        <div>
          <div class="label-tech">SALUTE DELLA BATTERIA · MINIMI NOTTURNI &amp; CICLI</div>
          <h2 class={styles.subTitle}>Tenuta notturna e completamento carica</h2>
        </div>
        <div class="label-tech tnum">
          STACCO: {cutoffV !== null ? fmtV(cutoffV) : 'n/d'}
          {floatV !== null ? ` · FLOAT: ${fmtV(floatV)}` : ''}
        </div>
      </div>

      {/* Matrice 4 indicatori */}
      <div class={styles.healthMatrix}>
        <div class={styles.healthCell}>
          <span class="label-tech">GIORNI SENZA FLOAT</span>
          <span
            class={`${styles.healthValue} tnum`}
            style={{
              color:
                stats.total === 0
                  ? 'var(--ink-muted)'
                  : stats.noFloatDays > 0
                    ? 'var(--risk-caution)'
                    : 'var(--energy-float)',
            }}
          >
            {stats.total > 0 ? `${stats.noFloatDays} / ${stats.total}` : '—'}
          </span>
          <span class={styles.healthSub}>
            {stats.total > 0
              ? stats.noFloatDays === 0
                ? 'Carica completa raggiunta ogni giorno'
                : 'Giorni senza mantenimento (incluso oggi)'
              : 'In attesa di riepiloghi giornalieri'}
          </span>
        </div>

        <div class={styles.healthCell}>
          <span class="label-tech">TEMPO MEDIO AL FLOAT</span>
          <span class={`${styles.healthValue} tnum`}>
            {stats.avgToFloatSec !== null ? fmtDuration(stats.avgToFloatSec) : '—'}
          </span>
          <span class={styles.healthSub}>
            {stats.toFloatCount > 0
              ? `Da 1ª carica su ${stats.toFloatCount} ${stats.toFloatCount === 1 ? 'giorno' : 'giorni'}`
              : 'Nessuna transizione a float registrata'}
          </span>
        </div>

        <div class={styles.healthCell}>
          <span class="label-tech">GIORNI CON STACCO LOAD</span>
          <span
            class={`${styles.healthValue} tnum`}
            style={{
              color:
                stats.total === 0
                  ? 'var(--ink-muted)'
                  : stats.loadOffDays > 0
                    ? 'var(--risk-critical)'
                    : 'var(--energy-float)',
            }}
          >
            {stats.total > 0 ? `${stats.loadOffDays}` : '—'}
          </span>
          <span class={styles.healthSub}>
            {stats.loadOffDays > 0
              ? `Totale uscita spenta: ${fmtDuration(stats.loadOffTotalSecs)}`
              : stats.total > 0
                ? 'Nessuno stacco su tutto il periodo'
                : 'Nessun dato giornaliero'}
          </span>
        </div>

        <div class={styles.healthCell}>
          <span class="label-tech">MINIMO NOTTURNO ASSOLUTO</span>
          <span
            class={`${styles.healthValue} tnum`}
            style={{
              color:
                stats.minMargin !== null && stats.minMargin <= 0.4
                  ? 'var(--risk-critical)'
                  : 'var(--ink-primary)',
            }}
          >
            {stats.minNightV !== null ? fmtV(stats.minNightV) : '—'}
          </span>
          <span class={styles.healthSub}>
            {stats.minNightV !== null && stats.minNightDate
              ? `${formatShortDate(stats.minNightDate)}${
                  stats.minMargin !== null
                    ? ` · ${stats.minMargin >= 0 ? '+' : ''}${stats.minMargin.toFixed(2)} V su stacco`
                    : ''
                }`
              : 'Disponibile dopo la prima notte'}
          </span>
        </div>
      </div>

      {/* Grafico minimo notturno vs soglia di stacco */}
      <div class={styles.nightChartWrap}>
        <div class={styles.techPanelHead}>
          <span class="label-tech">ANDAMENTO MINIMO NOTTURNO VS SOGLIA STACCO</span>
          <span class="label-tech tnum">
            {nightPoints.length} {nightPoints.length === 1 ? 'NOTTE' : 'NOTTI'}
          </span>
        </div>

        {nightPoints.length === 0 ? (
          <div class={styles.emptyPanel} style={{ border: 0 }}>
            <h3 class={styles.emptyTitle}>Nessun minimo notturno ancora consolidato</h3>
            <p class={styles.emptyDesc}>
              {cutoffV !== null
                ? `Soglia di stacco attiva sul regolatore: ${fmtV(cutoffV)}${
                    reconnectV !== null ? ` (riaggancio ${fmtV(reconnectV)})` : ''
                  }. Il grafico confronterà automaticamente il minimo di ogni notte con questa soglia.`
                : 'Appena l’archivio consoliderà la prima notte, vedrai qui l’andamento rispetto alla soglia di stacco.'}
            </p>
          </div>
        ) : (
          <>
            <div class={styles.cursorStatusBar}>
              <span
                class="tnum"
                ref={(el) => {
                  hoverTextRef.current = el;
                }}
              >
                Tocca un punto notturno per vedere margine su stacco e aprire il giorno
              </span>
            </div>
            <div
              ref={boxRef}
              class={styles.nightCanvasBox}
              onPointerMove={handlePointer}
              onPointerDown={handlePointer}
              onPointerLeave={handleLeave}
              onClick={handleClick}
            >
              <canvas ref={baseRef} class={styles.canvasLayer} />
              <canvas ref={overlayRef} class={styles.canvasOverlay} />
            </div>
          </>
        )}
      </div>

      {/* Nota esplicita SoC non affidabile */}
      <div class={styles.socNotice}>
        <div>
          <strong>Nota sullo stato di carica (SoC):</strong> il server non fornisce una percentuale
          SoC affidabile (la tensione a vuoto di una batteria gel 12 V cambia con carico, corrente
          e temperatura). Usa il minimo notturno a riposo e il raggiungimento del{' '}
          <span class="mono">float</span> come indicatori reali.
        </div>
        {latestEst && stats.latestNightV !== null && (
          <div class={styles.socEstimatePill} style={{ borderColor: latestEst.color, color: latestEst.color }}>
            STIMA QUALITATIVA ({formatShortDate(stats.latestNightDate || '')}): {latestEst.label}
          </div>
        )}
      </div>
    </section>
  );
}
