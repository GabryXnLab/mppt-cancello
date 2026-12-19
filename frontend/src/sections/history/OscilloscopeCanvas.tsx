import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, downloadHistoryCsv, getHistory } from '@/core/api/client';
import type { HistoryGap, HistoryResponse, HistorySeriesColumn } from '@/core/api/types';
import { fmtDuration } from '@/core/format';
import { shouldReduceMotion } from '@/core/pwa/store';
import { appState, nowSec } from '@/core/state/store';
import {
  computeDomain,
  findGapAt,
  findNearestIndex,
  getGapHatchPattern,
  segmentSeries,
  syncCanvasSize,
} from './canvasUtils';
import styles from './HistorySection.module.css';
import {
  ALL_SERIES_QUERY,
  HISTORY_SERIES,
  SERIES_MAP,
  STEP_OPTIONS,
  WINDOW_PRESETS,
  type SeriesKey,
  type StepOption,
  type WindowPreset,
} from './series';
import {
  formatAxisTimestamp,
  formatStampFull,
  fromDateTimeLocalInput,
  toDateTimeLocalInput,
} from './time';

export interface ExternalRangeRequest {
  key: number;
  from: number;
  to: number;
  label: string;
}

interface OscilloscopeCanvasProps {
  tz: string;
  cutoffV: number | null;
  refreshTick: number;
  externalRange: ExternalRangeRequest | null;
  onClearExternalRange: () => void;
  isMockEmpty: boolean;
  isMockLoading: boolean;
  isMockError: boolean;
  onEmptyCheck?: (hasSamples: boolean) => void;
}

type HistoryResponseExtended = HistoryResponse & {
  step_s?: number;
  source?: string;
};

interface ComputedView {
  from: number;
  to: number;
  span: number;
  t: number[];
  gaps: HistoryGap[];
  series: Record<string, HistorySeriesColumn>;
  compareT: number[];
  compareGaps: HistoryGap[];
  compareSeries: Record<string, HistorySeriesColumn>;
  domains: Record<SeriesKey, [number, number]>;
  activeKeys: SeriesKey[];
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}

interface ScrubState {
  active: boolean;
  pinned: boolean;
  clientX: number | null;
  downX: number | null;
  downY: number | null;
  horizontalLock: boolean;
}

function fmtSeriesNum(v: number | null | undefined, digits: number, unit: string): string {
  if (v == null || Number.isNaN(v)) return '—';
  return `${v.toFixed(digits)} ${unit}`;
}

function sourceLabel(src?: string): string {
  switch (src) {
    case 'samples':
      return 'campioni grezzi';
    case 'rollup_1m':
      return 'aggregazione 1 min';
    case 'rollup_1h':
      return 'aggregazione 1 ora';
    default:
      return '';
  }
}

export function OscilloscopeCanvas({
  tz,
  cutoffV,
  refreshTick,
  externalRange,
  onClearExternalRange,
  isMockEmpty,
  isMockLoading,
  isMockError,
  onEmptyCheck,
}: OscilloscopeCanvasProps) {
  const [preset, setPreset] = useState<WindowPreset>('24h');
  const [step, setStep] = useState<StepOption>('auto');
  const [enabled, setEnabled] = useState<Record<SeriesKey, boolean>>({
    batt_v: true,
    pv_v: true,
    charge_a: true,
    temp_batt_c: true,
  });
  const [compareEnabled, setCompareEnabled] = useState(false);

  // Intervallo personalizzato
  const [customOpen, setCustomOpen] = useState(false);
  const [customRange, setCustomRange] = useState<{ from: number; to: number } | null>(null);
  const [customFromInput, setCustomFromInput] = useState('');
  const [customToInput, setCustomToInput] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  // Stato fetch
  const [data, setData] = useState<HistoryResponseExtended | null>(null);
  const [compareData, setCompareData] = useState<HistoryResponseExtended | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isRawOverflow, setIsRawOverflow] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);

  // Ancoraggio temporale dell'ultima finestra mobile richiesta
  const [anchorNow, setAnchorNow] = useState<number>(() =>
    Math.max(nowSec.value, appState.value?.sample?.ts ?? 0),
  );
  const didAutoFitRef = useRef(false);
  const isManualPresetRef = useRef(false);

  // Refs per Canvas e readout ad alte prestazioni (0 re-render nello scrub)
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const visibleRef = useRef<boolean>(true);
  const scrubRef = useRef<ScrubState>({
    active: false,
    pinned: false,
    clientX: null,
    downX: null,
    downY: null,
    horizontalLock: false,
  });
  const rafRef = useRef<number | null>(null);

  // Refs DOM per aggiornare i valori sonda durante lo scrub senza re-render
  const probeValRefs = useRef<Record<SeriesKey, HTMLElement | null>>({
    batt_v: null,
    pv_v: null,
    charge_a: null,
    temp_batt_c: null,
  });
  const probeSubRefs = useRef<Record<SeriesKey, HTMLElement | null>>({
    batt_v: null,
    pv_v: null,
    charge_a: null,
    temp_batt_c: null,
  });
  const cursorTextRef = useRef<HTMLElement | null>(null);
  const cursorReleaseRef = useRef<HTMLButtonElement | null>(null);

  // Quando arriva un salto a giorno dall'esterno (nastro giorni)
  useEffect(() => {
    if (!externalRange) return;
    isManualPresetRef.current = true;
    setPreset('day');
    setCustomOpen(false);
    setCustomError(null);
    setCustomRange({ from: externalRange.from, to: externalRange.to });
  }, [externalRange]);

  // Aggiorna l'ancora quando il parent chiede un refresh manuale
  useEffect(() => {
    if (refreshTick > 0) {
      setAnchorNow(Math.max(nowSec.value, appState.value?.sample?.ts ?? 0));
    }
  }, [refreshTick]);

  // Calcola [from, to] effettivi della finestra corrente
  const windowBounds = useMemo<[number, number]>(() => {
    if ((preset === 'custom' || preset === 'day') && customRange) {
      return [customRange.from, customRange.to];
    }
    const found = WINDOW_PRESETS.find((w) => w.id === preset);
    const secs = found ? found.seconds : 86400;
    const to = anchorNow;
    return [to - secs, to];
  }, [preset, customRange, anchorNow]);

  // Fetch /history (+ eventuale periodo precedente)
  useEffect(() => {
    if (isMockEmpty) {
      setData(null);
      setCompareData(null);
      setLoading(false);
      setError(null);
      setIsRawOverflow(false);
      onEmptyCheck?.(false);
      return;
    }
    if (isMockLoading) {
      setLoading(true);
      setError(null);
      return;
    }
    if (isMockError) {
      setLoading(false);
      setError('Server di telemetria non raggiungibile (503).');
      return;
    }

    let cancelled = false;
    const [from, to] = windowBounds;
    const span = Math.max(60, to - from);

    setLoading(true);
    setError(null);
    setIsRawOverflow(false);

    const loadMain = getHistory({ series: ALL_SERIES_QUERY, from, to, step });
    const loadPrev = compareEnabled
      ? getHistory({
          series: ALL_SERIES_QUERY,
          from: from - span,
          to: from,
          step,
        }).catch(() => null)
      : Promise.resolve(null);

    Promise.all([loadMain, loadPrev])
      .then(([mainRes, prevRes]) => {
        if (cancelled) return;
        const ext = mainRes as HistoryResponseExtended;

        // Auto-adattamento una-tantum al primo avvio (es. demo avviata da pochi minuti)
        if (!didAutoFitRef.current && !isManualPresetRef.current && preset === '24h') {
          didAutoFitRef.current = true;
          if (ext.t.length > 0) {
            const firstT = ext.t[0];
            const coveredSpan = to - firstT;
            if (coveredSpan <= 3600) {
              setPreset('1h');
              return;
            }
            if (coveredSpan <= 6 * 3600) {
              setPreset('6h');
              return;
            }
          }
        }

        setData(ext);
        setCompareData((prevRes as HistoryResponseExtended | null) ?? null);
        setLoading(false);
        onEmptyCheck?.(ext.t.length > 0);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof ApiError ? err.detail : 'Errore nel caricamento dello storico.';
        const rawErr =
          err instanceof ApiError &&
          (msg.includes('step=raw') || msg.includes('troppi campioni'));
        setIsRawOverflow(rawErr);
        setError(msg);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [windowBounds, step, compareEnabled, isMockEmpty, isMockLoading, isMockError, preset]);

  // Prepara struttura dati normalizzata per il rendering Canvas
  const computedView = useMemo<ComputedView | null>(() => {
    if (!data) return null;
    const [reqFrom, reqTo] = windowBounds;
    const from = data.from ?? reqFrom;
    const to = data.to ?? reqTo;
    const span = Math.max(1, to - from);
    const activeKeys = HISTORY_SERIES.map((s) => s.key).filter((k) => enabled[k]);

    const compareT = compareData ? compareData.t.map((ts) => ts + span) : [];
    const compareGaps = compareData
      ? compareData.gaps.map((g) => ({ from: g.from + span, to: g.to + span }))
      : [];

    const domains = {} as Record<SeriesKey, [number, number]>;
    for (const s of HISTORY_SERIES) {
      const col = data.series[s.key];
      const prevCol = compareData?.series[s.key];
      domains[s.key] = computeDomain(col, prevCol, s.minSpan, s.nonNegative);
    }

    const padLeft = activeKeys.length >= 1 ? 44 : 12;
    const padRight = activeKeys.length >= 2 ? 44 : 14;

    return {
      from,
      to,
      span,
      t: data.t,
      gaps: data.gaps,
      series: data.series,
      compareT,
      compareGaps,
      compareSeries: compareData?.series ?? {},
      domains,
      activeKeys,
      padLeft,
      padRight,
      padTop: 24,
      padBottom: 26,
    };
  }, [data, compareData, windowBounds, enabled]);

  // Statistiche di riepilogo finestra per i riquadri sonda quando lo scrub è spento
  const summaryStats = useMemo(() => {
    const out = {} as Record<
      SeriesKey,
      { last: number | null; min: number | null; max: number | null }
    >;
    for (const s of HISTORY_SERIES) {
      const col = data?.series[s.key];
      if (!col || col.avg.length === 0) {
        out[s.key] = { last: null, min: null, max: null };
        continue;
      }
      let last: number | null = null;
      let minVal = Infinity;
      let maxVal = -Infinity;
      for (let i = 0; i < col.avg.length; i++) {
        const a = col.avg[i];
        const mn = col.min[i];
        const mx = col.max[i];
        if (a != null && !Number.isNaN(a)) last = a;
        if (mn != null && !Number.isNaN(mn) && mn < minVal) minVal = mn;
        if (mx != null && !Number.isNaN(mx) && mx > maxVal) maxVal = mx;
      }
      out[s.key] = {
        last,
        min: Number.isFinite(minVal) ? minVal : null,
        max: Number.isFinite(maxVal) ? maxVal : null,
      };
    }
    return out;
  }, [data]);

  // Aggiorna testi dei readout (barra sonde e barra cursore) senza triggerare re-render Preact
  const updateReadoutDom = useCallback(
    (view: ComputedView | null, scrubTs: number | null, idx: number, gap: HistoryGap | null) => {
      if (!view || scrubTs === null) {
        for (const s of HISTORY_SERIES) {
          const st = summaryStats[s.key];
          const valEl = probeValRefs.current[s.key];
          const subEl = probeSubRefs.current[s.key];
          if (valEl) valEl.textContent = fmtSeriesNum(st.last, s.digits, s.unit);
          if (subEl) {
            subEl.textContent =
              st.min != null && st.max != null
                ? `min ${st.min.toFixed(s.digits)} · max ${st.max.toFixed(s.digits)}`
                : 'nessun campione';
          }
        }
        if (cursorTextRef.current) {
          cursorTextRef.current.textContent =
            view && view.t.length > 0
              ? 'Tocca o scorri sul tracciato per ispezionare min / avg / max'
              : 'Nessun campione nella finestra selezionata';
          cursorTextRef.current.className = '';
        }
        if (cursorReleaseRef.current) {
          cursorReleaseRef.current.style.display = 'none';
        }
        return;
      }

      if (cursorReleaseRef.current) {
        cursorReleaseRef.current.style.display = scrubRef.current.pinned ? 'inline-flex' : 'none';
      }

      if (gap) {
        const dur = fmtDuration(gap.to - gap.from);
        if (cursorTextRef.current) {
          cursorTextRef.current.textContent = `${formatStampFull(scrubTs, tz)} · BUCO DI RACCOLTA (${dur}) — nessuna lettura registrata`;
          cursorTextRef.current.className = styles.cursorGapMsg;
        }
        for (const s of HISTORY_SERIES) {
          const valEl = probeValRefs.current[s.key];
          const subEl = probeSubRefs.current[s.key];
          if (valEl) valEl.textContent = '—';
          if (subEl) subEl.textContent = 'buco di raccolta';
        }
        return;
      }

      const sampleTs = idx >= 0 ? view.t[idx] : scrubTs;
      const cmpIdx =
        compareEnabled && view.compareT.length > 0
          ? findNearestIndex(view.compareT, sampleTs)
          : -1;
      const cmpValid =
        cmpIdx >= 0 &&
        Math.abs(view.compareT[cmpIdx] - sampleTs) <= Math.max(120, view.span / 30) &&
        !findGapAt(sampleTs, view.compareGaps);

      if (cursorTextRef.current) {
        cursorTextRef.current.textContent = `Cursore: ${formatStampFull(sampleTs, tz)}${
          compareEnabled ? ' (confronto tratteggiato attivo)' : ''
        }`;
        cursorTextRef.current.className = '';
      }

      for (const s of HISTORY_SERIES) {
        const col = view.series[s.key];
        const valEl = probeValRefs.current[s.key];
        const subEl = probeSubRefs.current[s.key];
        if (!col || idx < 0) {
          if (valEl) valEl.textContent = '—';
          if (subEl) subEl.textContent = 'nessun dato';
          continue;
        }
        const vAvg = col.avg[idx];
        const vMin = col.min[idx];
        const vMax = col.max[idx];
        if (valEl) valEl.textContent = fmtSeriesNum(vAvg, s.digits, s.unit);
        if (subEl) {
          let sub =
            vMin != null && vMax != null
              ? `min ${vMin.toFixed(s.digits)} · max ${vMax.toFixed(s.digits)}`
              : '—';
          if (cmpValid) {
            const cmpCol = view.compareSeries[s.key];
            const cmpV = cmpCol?.avg[cmpIdx];
            if (cmpV != null && !Number.isNaN(cmpV)) {
              sub += ` · prec ${cmpV.toFixed(s.digits)}`;
            }
          }
          subEl.textContent = sub;
        }
      }
    },
    [summaryStats, tz, compareEnabled],
  );

  // Disegna il layer base statico (reticolo, gap, bande min/max, tracce, scale)
  const drawBase = useCallback(() => {
    const canvas = baseCanvasRef.current;
    const { width, height } = sizeRef.current;
    if (!canvas || width <= 0 || height <= 0) return;

    const synced = syncCanvasSize(canvas, width, height);
    if (!synced) return;
    const { ctx } = synced;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#050506';
    ctx.fillRect(0, 0, width, height);

    if (!computedView) return;
    const {
      from,
      to,
      span,
      t,
      gaps,
      series,
      compareT,
      compareGaps,
      compareSeries,
      domains,
      activeKeys,
      padLeft,
      padRight,
      padTop,
      padBottom,
    } = computedView;

    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);
    const plotRight = padLeft + plotW;
    const plotBottom = padTop + plotH;

    const timeToX = (ts: number) => padLeft + ((ts - from) / span) * plotW;
    const valToY = (val: number, [dMin, dMax]: [number, number]) => {
      const ratio = (val - dMin) / Math.max(1e-6, dMax - dMin);
      return plotBottom - ratio * plotH;
    };

    // 1. Reticolo tecnico hairline + croci di registro
    const yTicks = 4;
    const xTicks = width < 500 ? 4 : 6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= yTicks; i++) {
      const y = Math.round(padTop + (plotH * i) / yTicks) + 0.5;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(plotRight, y);
    }
    for (let j = 0; j <= xTicks; j++) {
      const x = Math.round(padLeft + (plotW * j) / xTicks) + 0.5;
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, plotBottom);
    }
    ctx.stroke();

    // Croci di registro alle intersezioni
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.beginPath();
    for (let i = 1; i < yTicks; i++) {
      const y = Math.round(padTop + (plotH * i) / yTicks) + 0.5;
      for (let j = 1; j < xTicks; j++) {
        const x = Math.round(padLeft + (plotW * j) / xTicks) + 0.5;
        ctx.moveTo(x - 2.5, y);
        ctx.lineTo(x + 2.5, y);
        ctx.moveTo(x, y - 2.5);
        ctx.lineTo(x, y + 2.5);
      }
    }
    ctx.stroke();

    // 2. Fasce esplicite per i buchi di raccolta (gaps[])
    const hatch = getGapHatchPattern(ctx);
    for (const g of gaps) {
      const gf = Math.max(from, g.from);
      const gt = Math.min(to, g.to);
      if (gt <= gf) continue;
      let x1 = timeToX(gf);
      let x2 = timeToX(gt);
      if (x2 - x1 < 2) {
        const mid = (x1 + x2) / 2;
        x1 = mid - 1;
        x2 = mid + 1;
      }
      const gw = x2 - x1;
      ctx.fillStyle = 'rgba(251, 113, 133, 0.07)';
      ctx.fillRect(x1, padTop, gw, plotH);
      if (hatch && gw >= 4) {
        ctx.fillStyle = hatch;
        ctx.fillRect(x1, padTop, gw, plotH);
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 113, 133, 0.48)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x1) + 0.5, padTop);
      ctx.lineTo(Math.round(x1) + 0.5, plotBottom);
      if (gw >= 4) {
        ctx.moveTo(Math.round(x2) + 0.5, padTop);
        ctx.lineTo(Math.round(x2) + 0.5, plotBottom);
      }
      ctx.stroke();
      ctx.restore();

      if (gw >= 36) {
        ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('GAP', x1 + gw / 2, padTop + 4);
      }
    }

    // Clip all'area plot per evitare sbavature sulle curve
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop, plotW, plotH);
    ctx.clip();

    // 3. Linea soglia di stacco su batt_v se visibile o indicatore margine
    if (enabled.batt_v && cutoffV !== null) {
      const [bMin, bMax] = domains.batt_v;
      if (cutoffV >= bMin && cutoffV <= bMax) {
        const yCut = Math.round(valToY(cutoffV, [bMin, bMax])) + 0.5;
        ctx.save();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(padLeft, yCut);
        ctx.lineTo(plotRight, yCut);
        ctx.stroke();
        ctx.fillStyle = '#EF4444';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`STACCO ${cutoffV.toFixed(2)}V`, padLeft + 4, yCut - 2);
        ctx.restore();
      }
    }

    // 4. Bande min/max traslucide (spezzate sui gap!)
    for (const key of activeKeys) {
      const cfg = SERIES_MAP[key];
      const col = series[key];
      const dom = domains[key];
      const segs = segmentSeries(t, col, gaps);
      if (segs.length === 0) continue;

      ctx.save();
      ctx.fillStyle = cfg.color;
      ctx.globalAlpha = 0.16;
      for (const seg of segs) {
        if (seg.length === 1) {
          const idx = seg[0];
          const vMin = col.min[idx];
          const vMax = col.max[idx];
          if (vMin != null && vMax != null && vMax !== vMin) {
            const x = timeToX(t[idx]);
            const y1 = valToY(vMax, dom);
            const y2 = valToY(vMin, dom);
            ctx.fillRect(x - 1, y1, 2, Math.max(1, y2 - y1));
          }
          continue;
        }
        let hasSpread = false;
        for (const idx of seg) {
          if (col.min[idx] !== col.max[idx]) {
            hasSpread = true;
            break;
          }
        }
        if (!hasSpread) continue;

        ctx.beginPath();
        for (let k = 0; k < seg.length; k++) {
          const idx = seg[k];
          const x = timeToX(t[idx]);
          const y = valToY(col.max[idx] ?? col.avg[idx] ?? 0, dom);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let k = seg.length - 1; k >= 0; k--) {
          const idx = seg[k];
          const x = timeToX(t[idx]);
          const y = valToY(col.min[idx] ?? col.avg[idx] ?? 0, dom);
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 5. Tracce periodo precedente (tratteggiate, spezzate sui propri gap)
    if (compareEnabled && compareT.length > 0) {
      for (const key of activeKeys) {
        const cfg = SERIES_MAP[key];
        const cmpCol = compareSeries[key];
        const dom = domains[key];
        const segs = segmentSeries(compareT, cmpCol, compareGaps);
        if (segs.length === 0) continue;

        ctx.save();
        ctx.strokeStyle = cfg.color;
        ctx.globalAlpha = 0.52;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        for (const seg of segs) {
          if (seg.length === 1) {
            const idx = seg[0];
            const val = cmpCol.avg[idx];
            if (val != null) {
              ctx.beginPath();
              ctx.arc(timeToX(compareT[idx]), valToY(val, dom), 1.8, 0, Math.PI * 2);
              ctx.stroke();
            }
            continue;
          }
          ctx.beginPath();
          for (let k = 0; k < seg.length; k++) {
            const idx = seg[k];
            const x = timeToX(compareT[idx]);
            const y = valToY(cmpCol.avg[idx] ?? 0, dom);
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 6. Linee principali avg (spezzate sui gap!)
    for (const key of activeKeys) {
      const cfg = SERIES_MAP[key];
      const col = series[key];
      const dom = domains[key];
      const segs = segmentSeries(t, col, gaps);
      if (segs.length === 0) continue;

      ctx.save();
      ctx.strokeStyle = cfg.color;
      ctx.fillStyle = cfg.color;
      ctx.lineWidth = key === activeKeys[0] ? 2 : 1.75;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      for (const seg of segs) {
        if (seg.length === 1) {
          const idx = seg[0];
          const val = col.avg[idx];
          if (val != null) {
            ctx.beginPath();
            ctx.arc(timeToX(t[idx]), valToY(val, dom), 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
          continue;
        }
        ctx.beginPath();
        for (let k = 0; k < seg.length; k++) {
          const idx = seg[k];
          const x = timeToX(t[idx]);
          const y = valToY(col.avg[idx] ?? 0, dom);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore(); // Fine clip

    // Bordo plot inferiore
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(plotBottom) + 0.5);
    ctx.lineTo(plotRight, Math.round(plotBottom) + 0.5);
    ctx.stroke();

    // 7. Etichette Asse Y sinistro (1° canale attivo) e destro (2° canale attivo)
    ctx.font = '10px "JetBrains Mono", monospace';
    if (activeKeys[0]) {
      const s0 = SERIES_MAP[activeKeys[0]];
      const [d0Min, d0Max] = domains[activeKeys[0]];
      ctx.fillStyle = s0.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`${s0.chLabel} ${s0.unit}`, 4, 4);

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= yTicks; i++) {
        const ratio = 1 - i / yTicks;
        const val = d0Min + ratio * (d0Max - d0Min);
        const y = padTop + (plotH * i) / yTicks;
        ctx.fillText(val.toFixed(s0.digits === 2 && d0Max - d0Min < 5 ? 2 : 1), padLeft - 5, y);
      }
    }

    if (activeKeys[1]) {
      const s1 = SERIES_MAP[activeKeys[1]];
      const [d1Min, d1Max] = domains[activeKeys[1]];
      ctx.fillStyle = s1.color;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(`${s1.chLabel} ${s1.unit}`, width - 4, 4);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= yTicks; i++) {
        const ratio = 1 - i / yTicks;
        const val = d1Min + ratio * (d1Max - d1Min);
        const y = padTop + (plotH * i) / yTicks;
        ctx.fillText(val.toFixed(s1.digits === 2 && d1Max - d1Min < 5 ? 2 : 1), plotRight + 5, y);
      }
    }

    // 8. Etichette Asse X (orari fuso locale)
    ctx.fillStyle = '#9BA1AE';
    ctx.textBaseline = 'top';
    for (let j = 0; j <= xTicks; j++) {
      const ratio = j / xTicks;
      const ts = Math.round(from + ratio * span);
      const x = padLeft + ratio * plotW;
      ctx.textAlign = j === 0 ? 'left' : j === xTicks ? 'right' : 'center';
      ctx.fillText(formatAxisTimestamp(ts, span, tz), x, plotBottom + 7);
    }
  }, [computedView, enabled, compareEnabled, cutoffV, tz]);

  // Disegna il layer overlay dello scrub interattivo
  const drawOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const { width, height } = sizeRef.current;
    if (!canvas || width <= 0 || height <= 0) return;

    const synced = syncCanvasSize(canvas, width, height);
    if (!synced) return;
    const { ctx } = synced;
    ctx.clearRect(0, 0, width, height);

    const scrub = scrubRef.current;
    if (!computedView || !scrub.active || scrub.clientX === null) {
      updateReadoutDom(computedView, null, -1, null);
      return;
    }

    const { from, span, t, gaps, series, domains, activeKeys, padLeft, padRight, padTop, padBottom } =
      computedView;
    const plotW = Math.max(10, width - padLeft - padRight);
    const plotH = Math.max(10, height - padTop - padBottom);
    const plotRight = padLeft + plotW;
    const plotBottom = padTop + plotH;

    const clampedX = Math.max(padLeft, Math.min(plotRight, scrub.clientX));
    const targetTs = from + ((clampedX - padLeft) / plotW) * span;
    const gap = findGapAt(targetTs, gaps);

    if (gap) {
      // Mirino su gap esplicito
      const xPos = Math.round(clampedX) + 0.5;
      ctx.save();
      ctx.strokeStyle = '#FB7185';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xPos, padTop);
      ctx.lineTo(xPos, plotBottom);
      ctx.stroke();

      // Pill in cima al mirino
      const label = `GAP · ${formatAxisTimestamp(Math.round(targetTs), span, tz)}`;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 12;
      const boxX = Math.max(padLeft, Math.min(plotRight - tw, xPos - tw / 2));
      ctx.fillStyle = '#190B0E';
      ctx.fillRect(boxX, 3, tw, 17);
      ctx.strokeStyle = '#FB7185';
      ctx.setLineDash([]);
      ctx.strokeRect(boxX + 0.5, 3.5, tw - 1, 16);
      ctx.fillStyle = '#FB7185';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, boxX + tw / 2, 12);
      ctx.restore();

      updateReadoutDom(computedView, Math.round(targetTs), -1, gap);
      return;
    }

    if (t.length === 0) {
      updateReadoutDom(computedView, null, -1, null);
      return;
    }

    const idx = findNearestIndex(t, targetTs);
    if (idx < 0) {
      updateReadoutDom(computedView, null, -1, null);
      return;
    }

    const sampleTs = t[idx];
    const xPos = padLeft + ((sampleTs - from) / span) * plotW;

    // Linea verticale mirino
    ctx.save();
    ctx.strokeStyle = 'rgba(246, 247, 250, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xPos) + 0.5, padTop);
    ctx.lineTo(Math.round(xPos) + 0.5, plotBottom);
    ctx.stroke();

    // Pallini sui campioni delle tracce attive
    for (const key of activeKeys) {
      const cfg = SERIES_MAP[key];
      const val = series[key]?.avg[idx];
      if (val == null || Number.isNaN(val)) continue;
      const [dMin, dMax] = domains[key];
      const ratio = (val - dMin) / Math.max(1e-6, dMax - dMin);
      const y = plotBottom - ratio * plotH;

      ctx.beginPath();
      ctx.arc(xPos, y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#050506';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = cfg.color;
      ctx.stroke();
    }

    // Pill timestamp sopra il mirino
    const label = formatStampFull(sampleTs, tz);
    ctx.font = '600 10px "JetBrains Mono", monospace';
    const tw = ctx.measureText(label).width + 12;
    const boxX = Math.max(padLeft, Math.min(plotRight - tw, xPos - tw / 2));
    ctx.fillStyle = '#12141A';
    ctx.fillRect(boxX, 3, tw, 17);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(boxX + 0.5, 3.5, tw - 1, 16);
    ctx.fillStyle = '#F6F7FA';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, boxX + tw / 2, 12);
    ctx.restore();

    updateReadoutDom(computedView, sampleTs, idx, null);
  }, [computedView, tz, updateReadoutDom]);

  const scheduleOverlay = useCallback(() => {
    if (!visibleRef.current || document.hidden) return;
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      drawOverlay();
    });
  }, [drawOverlay]);

  // Ridisegna base + overlay quando cambiano i dati o la vista
  useEffect(() => {
    drawBase();
    drawOverlay();
  }, [drawBase, drawOverlay]);

  // ResizeObserver & IntersectionObserver & visibilitychange
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const updateSize = () => {
      const rect = vp.getBoundingClientRect();
      sizeRef.current = { width: rect.width, height: rect.height };
      drawBase();
      drawOverlay();
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(vp);

    const io = new IntersectionObserver(
      (entries) => {
        visibleRef.current = entries[0]?.isIntersecting ?? true;
        if (!visibleRef.current && rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      },
      { threshold: 0.05 },
    );
    io.observe(vp);

    const onVis = () => {
      if (document.hidden && rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [drawBase, drawOverlay]);

  // Gestori scrub Pointer / Touch
  const getLocalX = (clientX: number): number | null => {
    const vp = viewportRef.current;
    if (!vp) return null;
    const rect = vp.getBoundingClientRect();
    return clientX - rect.left;
  };

  const handlePointerDown = (e: PointerEvent) => {
    const lx = getLocalX(e.clientX);
    if (lx === null) return;
    if (e.pointerType === 'mouse') {
      scrubRef.current = {
        active: true,
        pinned: false,
        clientX: lx,
        downX: e.clientX,
        downY: e.clientY,
        horizontalLock: true,
      };
      scheduleOverlay();
    } else {
      scrubRef.current = {
        active: scrubRef.current.active,
        pinned: scrubRef.current.pinned,
        clientX: scrubRef.current.clientX,
        downX: e.clientX,
        downY: e.clientY,
        horizontalLock: false,
      };
    }
  };

  const handlePointerMove = (e: PointerEvent) => {
    const lx = getLocalX(e.clientX);
    if (lx === null) return;
    if (e.pointerType === 'mouse') {
      scrubRef.current = {
        active: true,
        pinned: false,
        clientX: lx,
        downX: null,
        downY: null,
        horizontalLock: true,
      };
      scheduleOverlay();
      return;
    }

    const cur = scrubRef.current;
    if (cur.downX !== null && cur.downY !== null && !cur.horizontalLock) {
      const dx = Math.abs(e.clientX - cur.downX);
      const dy = Math.abs(e.clientY - cur.downY);
      if (dx > 6 && dx > dy * 1.15) {
        cur.horizontalLock = true;
      } else if (dy > 8 && dy > dx) {
        // Scroll verticale in corso: lascia gestire al browser
        return;
      }
    }
    if (cur.horizontalLock) {
      cur.active = true;
      cur.pinned = true;
      cur.clientX = lx;
      scheduleOverlay();
    }
  };

  const handlePointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    const cur = scrubRef.current;
    if (cur.downX !== null && cur.downY !== null) {
      const dx = Math.abs(e.clientX - cur.downX);
      const dy = Math.abs(e.clientY - cur.downY);
      if (dx < 8 && dy < 8) {
        // Tap netto sul canvas: posiziona e fissa il cursore
        const lx = getLocalX(e.clientX);
        if (lx !== null) {
          scrubRef.current = {
            active: true,
            pinned: true,
            clientX: lx,
            downX: null,
            downY: null,
            horizontalLock: false,
          };
          scheduleOverlay();
          return;
        }
      }
    }
    cur.downX = null;
    cur.downY = null;
    cur.horizontalLock = false;
  };

  const handlePointerCancel = () => {
    const cur = scrubRef.current;
    cur.downX = null;
    cur.downY = null;
    cur.horizontalLock = false;
  };

  const handlePointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && !scrubRef.current.pinned) {
      scrubRef.current = {
        active: false,
        pinned: false,
        clientX: null,
        downX: null,
        downY: null,
        horizontalLock: false,
      };
      scheduleOverlay();
    }
  };

  const releaseScrub = () => {
    scrubRef.current = {
      active: false,
      pinned: false,
      clientX: null,
      downX: null,
      downY: null,
      horizontalLock: false,
    };
    drawOverlay();
  };

  // Azioni UI
  const selectPreset = (p: Exclude<WindowPreset, 'custom' | 'day'>) => {
    isManualPresetRef.current = true;
    setPreset(p);
    setCustomOpen(false);
    setCustomRange(null);
    setCustomError(null);
    setAnchorNow(Math.max(nowSec.value, appState.value?.sample?.ts ?? 0));
    onClearExternalRange();
  };

  const toggleCustomPanel = () => {
    if (!customOpen) {
      const [curFrom, curTo] = windowBounds;
      setCustomFromInput(toDateTimeLocalInput(curFrom, tz));
      setCustomToInput(toDateTimeLocalInput(curTo, tz));
      setCustomError(null);
    }
    setCustomOpen(!customOpen);
  };

  const applyCustomRange = (e: Event) => {
    e.preventDefault();
    const f = fromDateTimeLocalInput(customFromInput, tz);
    const tEnd = fromDateTimeLocalInput(customToInput, tz);
    if (f === null || tEnd === null) {
      setCustomError('Inserisci entrambe le date e ore valide.');
      return;
    }
    if (f >= tEnd) {
      setCustomError("L'inizio dell'intervallo deve precedere la fine.");
      return;
    }
    isManualPresetRef.current = true;
    setCustomError(null);
    setCustomRange({ from: f, to: tEnd });
    setPreset('custom');
    setCustomOpen(false);
    onClearExternalRange();
  };

  const toggleSeries = (key: SeriesKey) => {
    setEnabled((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleExportCsv = async () => {
    if (csvBusy || isMockEmpty || isMockLoading || isMockError) return;
    setCsvBusy(true);
    setCsvError(null);
    const [from, to] = windowBounds;
    const selected = HISTORY_SERIES.filter((s) => enabled[s.key]).map((s) => s.key);
    const seriesParam = selected.length > 0 ? selected.join(',') : ALL_SERIES_QUERY;
    try {
      await downloadHistoryCsv({
        series: seriesParam,
        from,
        to,
        step,
      });
    } catch (err) {
      setCsvError(err instanceof ApiError ? err.detail : 'Esportazione CSV non riuscita.');
    } finally {
      setCsvBusy(false);
    }
  };

  const activeGapsCount = data?.gaps?.length ?? 0;
  const totalGapSecs = useMemo(() => {
    if (!data?.gaps) return 0;
    const [from, to] = windowBounds;
    return data.gaps.reduce((acc, g) => {
      const gf = Math.max(from, g.from);
      const gt = Math.min(to, g.to);
      return acc + Math.max(0, gt - gf);
    }, 0);
  }, [data, windowBounds]);

  const effectiveStepText = data?.step
    ? `Passo: ${data.step}${data.source ? ` · ${sourceLabel(data.source)}` : ''}`
    : 'Passo: —';

  return (
    <div class={styles.scopeBench} aria-label="Oscilloscopio telemetria storica">
      <span class={styles.cornerMarkTL} aria-hidden="true" />
      <span class={styles.cornerMarkTR} aria-hidden="true" />
      <span class={styles.cornerMarkBL} aria-hidden="true" />
      <span class={styles.cornerMarkBR} aria-hidden="true" />

      {/* Intestazione banco oscilloscopio */}
      <div class={styles.scopeTopBar}>
        <div class={styles.scopeIdCluster}>
          <span class="label-tech">OSCILLOSCOPIO MULTI-TRACCIA</span>
          <span class={`${styles.scopeBadge} tnum`}>{effectiveStepText}</span>
          {data && (
            <span class={`${styles.scopeBadge} tnum`}>
              {data.t.length} punti · {activeGapsCount}{' '}
              {activeGapsCount === 1 ? 'buco' : 'buchi'}
              {totalGapSecs > 0 ? ` (${fmtDuration(totalGapSecs)})` : ''}
            </span>
          )}
          {preset === 'day' && externalRange && (
            <span class={styles.dayFocusBadge}>
              <span>GIORNO: {externalRange.label}</span>
              <button
                type="button"
                class={styles.dayFocusClear}
                onClick={() => selectPreset('24h')}
                aria-label="Esci dallo zoom giorno"
                title="Torna alla finestra mobile"
              >
                ×
              </button>
            </span>
          )}
        </div>

        <div class={styles.scopeActionCluster}>
          <button
            type="button"
            class={`${styles.toggleBtn} ${compareEnabled ? styles.toggleBtnOn : ''}`}
            onClick={() => setCompareEnabled((v) => !v)}
            aria-pressed={compareEnabled}
          >
            <span>Confronta prec.</span>
          </button>
          <button
            type="button"
            class={styles.csvBtn}
            onClick={() => void handleExportCsv()}
            disabled={csvBusy || isMockEmpty || isMockLoading || isMockError}
            title="Scarica CSV con colonna gap=1 sui buchi di raccolta"
          >
            <span>{csvBusy ? 'Esporto…' : 'Esporta CSV'}</span>
          </button>
        </div>
      </div>

      {/* Controlli Finestra e Risoluzione */}
      <div class={styles.controlStrip}>
        <div class={styles.segmentedGroup} role="group" aria-label="Finestra temporale">
          {WINDOW_PRESETS.map((w) => (
            <button
              key={w.id}
              type="button"
              class={`${styles.segBtn} ${preset === w.id ? styles.segBtnActive : ''}`}
              onClick={() => selectPreset(w.id)}
              aria-pressed={preset === w.id}
            >
              {w.label}
            </button>
          ))}
          <button
            type="button"
            class={`${styles.segBtn} ${preset === 'custom' || customOpen ? styles.segBtnActive : ''}`}
            onClick={toggleCustomPanel}
            aria-expanded={customOpen}
          >
            Pers.
          </button>
        </div>

        <div class={styles.secondaryControls}>
          <span class="label-tech">RISOLUZIONE</span>
          <div class={styles.segmentedGroup} role="group" aria-label="Passo campionamento">
            {STEP_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                class={`${styles.segBtn} ${step === opt.id ? styles.segBtnActive : ''}`}
                onClick={() => setStep(opt.id)}
                aria-pressed={step === opt.id}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Pannello intervallo personalizzato */}
      {customOpen && (
        <form class={styles.customRangeBar} onSubmit={applyCustomRange}>
          <label class={styles.fieldGroup}>
            <span class="label-tech">DA ({tz})</span>
            <input
              type="datetime-local"
              class={styles.dateInput}
              value={customFromInput}
              onInput={(e) => setCustomFromInput((e.target as HTMLInputElement).value)}
              required
            />
          </label>
          <label class={styles.fieldGroup}>
            <span class="label-tech">A ({tz})</span>
            <input
              type="datetime-local"
              class={styles.dateInput}
              value={customToInput}
              onInput={(e) => setCustomToInput((e.target as HTMLInputElement).value)}
              required
            />
          </label>
          <button type="submit" class={styles.applyRangeBtn}>
            Applica
          </button>
          {customError && (
            <div style={{ width: '100%', color: 'var(--risk-critical)', fontSize: '0.78rem' }}>
              {customError}
            </div>
          )}
        </form>
      )}

      {/* Strip Sonde (canali attivabili + readout aggiornato via ref) */}
      <div class={styles.probeStrip}>
        {HISTORY_SERIES.map((s) => {
          const active = enabled[s.key];
          const st = summaryStats[s.key];
          return (
            <button
              key={s.key}
              type="button"
              class={`${styles.probeCell} ${!active ? styles.probeCellMuted : ''}`}
              onClick={() => toggleSeries(s.key)}
              aria-pressed={active}
            >
              <div class={styles.probeHead}>
                <span class={styles.probeNameWrap}>
                  <span class={styles.probeDot} style={{ backgroundColor: s.color }} />
                  <span class={styles.probeTitle}>
                    {s.chLabel} · {s.label}
                  </span>
                </span>
                <span class={styles.probeStateTag}>{active ? 'ON' : 'OFF'}</span>
              </div>
              <div
                class={`${styles.probeVal} tnum`}
                ref={(el) => {
                  probeValRefs.current[s.key] = el;
                }}
              >
                {fmtSeriesNum(st.last, s.digits, s.unit)}
              </div>
              <div
                class={`${styles.probeSub} tnum`}
                ref={(el) => {
                  probeSubRefs.current[s.key] = el;
                }}
              >
                {st.min != null && st.max != null
                  ? `min ${st.min.toFixed(s.digits)} · max ${st.max.toFixed(s.digits)}`
                  : 'nessun campione'}
              </div>
            </button>
          );
        })}
      </div>

      {/* Barra stato cursore scrub */}
      <div class={styles.cursorStatusBar}>
        <span
          class="tnum"
          ref={(el) => {
            cursorTextRef.current = el;
          }}
        >
          Tocca o scorri sul tracciato per ispezionare min / avg / max
        </span>
        <button
          type="button"
          class={styles.cursorReleaseBtn}
          style={{ display: 'none' }}
          ref={(el) => {
            cursorReleaseRef.current = el;
          }}
          onClick={releaseScrub}
        >
          Libera cursore ×
        </button>
      </div>

      {/* Area Canvas 2D */}
      <div
        ref={viewportRef}
        class={styles.canvasViewport}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
      >
        <canvas ref={baseCanvasRef} class={styles.canvasLayer} />
        <canvas ref={overlayCanvasRef} class={styles.canvasOverlay} />

        {loading && (
          <div class={styles.canvasStateOverlay} role="status">
            <span class="label-tech">ACQUISIZIONE TRACCE…</span>
            {!shouldReduceMotion.value && (
              <div class={styles.loadingBar}>
                <div class={styles.loadingRunner} />
              </div>
            )}
          </div>
        )}

        {!loading && error && (
          <div class={styles.canvasStateOverlay} role="alert">
            <span class="label-tech" style={{ color: 'var(--risk-critical)' }}>
              LETTURA STORICO NON RIUSCITA
            </span>
            <p style={{ margin: 0, maxWidth: '46ch', fontSize: '0.84rem', color: 'var(--ink-secondary)' }}>
              {error}
            </p>
            {isRawOverflow && (
              <button
                type="button"
                class={styles.applyRangeBtn}
                onClick={() => setStep('auto')}
              >
                Passa a risoluzione Auto
              </button>
            )}
          </div>
        )}

        {!loading && !error && isMockEmpty && (
          <div class={styles.canvasStateOverlay}>
            <span class="label-tech">ARCHIVIO STORICO VUOTO</span>
            <p style={{ margin: 0, maxWidth: '46ch', fontSize: '0.84rem', color: 'var(--ink-secondary)' }}>
              Nessun campione registrato in questa finestra temporale.
            </p>
          </div>
        )}

        {!loading && !error && !isMockEmpty && data && data.t.length === 0 && (
          <div class={styles.canvasStateOverlay} style={{ background: 'rgba(5, 5, 6, 0.55)' }}>
            <span class="label-tech" style={{ color: 'var(--risk-danger)' }}>
              INTERVALLO INTERAMENTE COPERTO DA BUCO DI RACCOLTA
            </span>
            <p style={{ margin: 0, maxWidth: '48ch', fontSize: '0.82rem', color: 'var(--ink-secondary)' }}>
              Nessun campione tra {formatStampFull(windowBounds[0], tz)} e{' '}
              {formatStampFull(windowBounds[1], tz)}. Prova una finestra più ampia o un altro giorno.
            </p>
          </div>
        )}
      </div>

      {/* Footer legenda tecnica e nota CSV */}
      <div class={styles.scopeFooter}>
        <div class={styles.legendItems}>
          <span class={styles.legendItem}>
            <span class={styles.legendBand} />
            <span>Banda min/max</span>
          </span>
          <span class={styles.legendItem}>
            <span class={styles.legendGap} />
            <span>Buco esplicito (mai collegato)</span>
          </span>
          {compareEnabled && (
            <span class={styles.legendItem}>
              <span class={styles.legendDash} />
              <span>
                Periodo precedente
                {compareData && compareData.t.length === 0 ? ' (nessun dato)' : ''}
              </span>
            </span>
          )}
        </div>
        <span class="mono">
          {csvError
            ? `Errore CSV: ${csvError}`
            : 'CSV esportato con colonna gap=1 sui buchi di raccolta dichiarati'}
        </span>
      </div>
    </div>
  );
}
