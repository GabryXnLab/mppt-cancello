import type { HistoryGap, HistorySeriesColumn } from '@/core/api/types';

let cachedHatchCanvas: HTMLCanvasElement | null = null;

/** Pattern diagonale 45° memorizzato una sola volta per disegnare i buchi a 60 fps. */
export function getGapHatchPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (typeof document === 'undefined') return null;
  if (!cachedHatchCanvas) {
    const c = document.createElement('canvas');
    c.width = 10;
    c.height = 10;
    const g = c.getContext('2d');
    if (g) {
      g.strokeStyle = 'rgba(251, 113, 133, 0.22)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(-2, 10);
      g.lineTo(10, -2);
      g.moveTo(0, 12);
      g.lineTo(12, 0);
      g.stroke();
    }
    cachedHatchCanvas = c;
  }
  return ctx.createPattern(cachedHatchCanvas, 'repeat');
}

/** Ridimensiona un canvas con `dpr = Math.min(devicePixelRatio, 2)` solo quando necessario. */
export function syncCanvasSize(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): { ctx: CanvasRenderingContext2D; dpr: number; width: number; height: number } | null {
  const width = Math.max(1, Math.floor(cssWidth));
  const height = Math.max(1, Math.floor(cssHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, dpr, width, height };
}

/** Ricerca binaria dell'indice in `t[]` più vicino a `targetTs`. */
export function findNearestIndex(t: number[], targetTs: number): number {
  const n = t.length;
  if (n === 0) return -1;
  if (targetTs <= t[0]) return 0;
  if (targetTs >= t[n - 1]) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = t[mid];
    if (v === targetTs) return mid;
    if (v < targetTs) lo = mid + 1;
    else hi = mid - 1;
  }
  // `hi` < targetTs < `lo`
  const dLo = Math.abs(t[lo] - targetTs);
  const dHi = Math.abs(targetTs - t[hi]);
  return dLo < dHi ? lo : hi;
}

/** Restituisce il gap che contiene `ts`, se presente (`gaps` ordinati). */
export function findGapAt(ts: number, gaps: HistoryGap[]): HistoryGap | null {
  let lo = 0;
  let hi = gaps.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const g = gaps[mid];
    if (ts < g.from) hi = mid - 1;
    else if (ts > g.to) lo = mid + 1;
    else return g;
  }
  return null;
}

/**
 * Spezza la serie in segmenti continui senza mai attraversare `gaps[]` né valori null.
 */
export function segmentSeries(
  t: number[],
  col: HistorySeriesColumn | undefined,
  gaps: HistoryGap[],
): number[][] {
  if (!col || t.length === 0) return [];
  const avg = col.avg;
  const segments: number[][] = [];
  let current: number[] = [];
  let gIdx = 0;

  for (let i = 0; i < t.length; i++) {
    const v = avg[i];
    if (v == null || Number.isNaN(v)) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }

    if (current.length > 0) {
      const prevTs = t[current[current.length - 1]];
      const curTs = t[i];
      while (gIdx < gaps.length && gaps[gIdx].to <= prevTs) {
        gIdx++;
      }
      const hasGap =
        gIdx < gaps.length && gaps[gIdx].from < curTs && gaps[gIdx].to > prevTs;
      if (hasGap) {
        segments.push(current);
        current = [i];
        continue;
      }
    }
    current.push(i);
  }

  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

/** Calcola `[min, max]` con padding leggibile e protezione contro serie piatte. */
export function computeDomain(
  col: HistorySeriesColumn | undefined,
  compareCol: HistorySeriesColumn | undefined,
  minSpan: number,
  nonNegative = false,
): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;

  const scan = (c?: HistorySeriesColumn) => {
    if (!c) return;
    for (let i = 0; i < c.min.length; i++) {
      const vMin = c.min[i];
      const vMax = c.max[i];
      const vAvg = c.avg[i];
      if (vMin != null && !Number.isNaN(vMin)) {
        if (vMin < lo) lo = vMin;
        if (vMin > hi) hi = vMin;
      }
      if (vMax != null && !Number.isNaN(vMax)) {
        if (vMax < lo) lo = vMax;
        if (vMax > hi) hi = vMax;
      }
      if (vAvg != null && !Number.isNaN(vAvg)) {
        if (vAvg < lo) lo = vAvg;
        if (vAvg > hi) hi = vAvg;
      }
    }
  };

  scan(col);
  scan(compareCol);

  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return [0, minSpan];
  }

  const rawSpan = hi - lo;
  if (rawSpan < minSpan) {
    const mid = (lo + hi) / 2;
    let dMin = mid - minSpan / 2;
    let dMax = mid + minSpan / 2;
    if (nonNegative && lo >= 0 && dMin < 0) {
      dMax += -dMin;
      dMin = 0;
    }
    return [dMin, dMax];
  }
  const pad = rawSpan * 0.1;
  const dMin = nonNegative && lo >= 0 ? Math.max(0, lo - pad * 0.4) : lo - pad;
  return [dMin, hi + pad];
}
