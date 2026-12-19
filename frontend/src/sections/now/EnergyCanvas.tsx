import { useEffect, useRef } from 'preact/hooks';
import type { Schemas } from '@/core/api/types';
import { fmtA, fmtV, fmtW, phaseColorVar } from '@/core/format';
import styles from './now.module.css';

interface EnergyCanvasProps {
  pvV: number;
  powerW: number;
  chargeA: number;
  battV: number;
  phase: Schemas['Phase'] | null | undefined;
  loadOn: boolean;
  chargeBlocked: boolean;
  stale: boolean;
  reduceMotion: boolean;
  cutoffV: number;
  floatV?: number;
  chargeV: number;
}

interface PhaseRgb {
  r: number;
  g: number;
  b: number;
}

interface PaletteSet {
  rgb: PhaseRgb;
  solid: string;
  bright: string;
  soft: string;
  dim: string;
  faint: string;
  glow: string;
}

function makePalette(r: number, g: number, b: number, scale = 1): PaletteSet {
  const hr = Math.min(255, Math.round(r + (255 - r) * 0.65));
  const hg = Math.min(255, Math.round(g + (255 - g) * 0.65));
  const hb = Math.min(255, Math.round(b + (255 - b) * 0.65));
  return {
    rgb: { r, g, b },
    solid: `rgba(${r}, ${g}, ${b}, ${(0.96 * scale).toFixed(2)})`,
    bright: `rgba(${hr}, ${hg}, ${hb}, ${(0.98 * scale).toFixed(2)})`,
    soft: `rgba(${r}, ${g}, ${b}, ${(0.60 * scale).toFixed(2)})`,
    dim: `rgba(${r}, ${g}, ${b}, ${(0.24 * scale).toFixed(2)})`,
    faint: `rgba(${r}, ${g}, ${b}, ${(0.09 * scale).toFixed(2)})`,
    glow: `rgba(${r}, ${g}, ${b}, ${(0.16 * scale).toFixed(2)})`,
  };
}

const PALETTES: Record<string, PaletteSet> = {
  bulk: makePalette(255, 184, 0),
  absorb: makePalette(56, 189, 248),
  float: makePalette(52, 211, 153),
  night: makePalette(129, 140, 248, 0.92),
  blocked: makePalette(251, 113, 133),
  stale: makePalette(245, 158, 11, 0.72),
};

const LOAD_ON_PAL = makePalette(52, 211, 153);
const LOAD_OFF_PAL = makePalette(239, 68, 68);
const CUTOFF_COLOR = 'rgba(239, 68, 68, 0.92)';
const FLOAT_MARK_COLOR = 'rgba(52, 211, 153, 0.85)';
const CHARGE_MARK_COLOR = 'rgba(255, 184, 0, 0.82)';
const MONO_FONT = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const TWO_PI = Math.PI * 2;
const PV_START_A = -Math.PI * 0.76;
const PV_END_A = -Math.PI * 0.24;
const PV_MID_A = -Math.PI * 0.5;
const PV_SPAN_A = PV_END_A - PV_START_A;

// Batteria: arco a ferro di cavallo aperto in basso verso il bus di scarica (288 gradi)
const BATT_OPEN_HALF = Math.PI * 0.20;
const BATT_START_A = Math.PI * 0.5 + BATT_OPEN_HALF;
const BATT_END_A = Math.PI * 2.5 - BATT_OPEN_HALF;
const BATT_SPAN_A = BATT_END_A - BATT_START_A;

const RAIL_COUNT = 4;
const UPPER_PHOTONS = 24;
const LOWER_PULSES = 12;
const NIGHT_MOTES = 10;
const LOAD_PULSES = 4;

// Anchor verticali sincronizzati con now.module.css (.mpptBadgeLabel, .stageCenterReadout)
const MPPT_Y_RATIO = 0.305;
const BATT_Y_RATIO = 0.595;
const BUS_Y_RATIO = 0.855;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function battScaleNorm(v: number, cutoffV: number, chargeV: number): number {
  const minV = cutoffV - 0.35;
  const maxV = chargeV + 0.25;
  return clamp01((v - minV) / Math.max(0.8, maxV - minV));
}

function cubicPoint(
  t: number,
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  p3x: number,
  p3y: number,
  out: { x: number; y: number },
): void {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  out.x = uuu * p0x + 3 * uu * t * p1x + 3 * u * tt * p2x + ttt * p3x;
  out.y = uuu * p0y + 3 * uu * t * p1y + 3 * u * tt * p2y + ttt * p3y;
}

function traceChamferOctagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  rotOffset = Math.PI / 8,
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = rotOffset + (i * TWO_PI) / 8;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function polyPoint(pts: ReadonlyArray<readonly [number, number]>, t: number, out: { x: number; y: number }): void {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  let target = clamp01(t) * total;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const seg = Math.hypot(dx, dy);
    if (target <= seg || i === pts.length - 1) {
      const f = seg > 0 ? target / seg : 0;
      out.x = pts[i - 1][0] + dx * f;
      out.y = pts[i - 1][1] + dy * f;
      return;
    }
    target -= seg;
  }
}

export function EnergyCanvas({
  pvV,
  powerW,
  chargeA,
  battV,
  phase,
  loadOn,
  chargeBlocked,
  stale,
  reduceMotion,
  cutoffV,
  floatV = 13.8,
  chargeV,
}: EnergyCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Pool pre-allocato: zero allocazioni per fotogramma
  const poolRef = useRef<{
    uProg: Float32Array;
    uRail: Uint8Array;
    uSpeed: Float32Array;
    uLen: Float32Array;
    lProg: Float32Array;
    lSpeed: Float32Array;
    lOffset: Float32Array;
    moteAngle: Float32Array;
    moteRad: Float32Array;
    motePhase: Float32Array;
    loadProg: Float32Array;
    ptA: { x: number; y: number };
    ptB: { x: number; y: number };
  } | null>(null);

  if (!poolRef.current) {
    const uProg = new Float32Array(UPPER_PHOTONS);
    const uRail = new Uint8Array(UPPER_PHOTONS);
    const uSpeed = new Float32Array(UPPER_PHOTONS);
    const uLen = new Float32Array(UPPER_PHOTONS);
    for (let i = 0; i < UPPER_PHOTONS; i++) {
      uRail[i] = i % RAIL_COUNT;
      uProg[i] = (i * 0.273) % 1;
      uSpeed[i] = 0.42 + ((i * 13) % 7) * 0.045;
      uLen[i] = 0.08 + ((i * 17) % 5) * 0.015;
    }

    const lProg = new Float32Array(LOWER_PULSES);
    const lSpeed = new Float32Array(LOWER_PULSES);
    const lOffset = new Float32Array(LOWER_PULSES);
    for (let i = 0; i < LOWER_PULSES; i++) {
      lProg[i] = i / LOWER_PULSES;
      lSpeed[i] = 0.72 + (i % 3) * 0.14;
      lOffset[i] = ((i % 3) - 1) * 3.2;
    }

    const moteAngle = new Float32Array(NIGHT_MOTES);
    const moteRad = new Float32Array(NIGHT_MOTES);
    const motePhase = new Float32Array(NIGHT_MOTES);
    for (let i = 0; i < NIGHT_MOTES; i++) {
      moteAngle[i] = PV_START_A + ((i + 0.5) / NIGHT_MOTES) * PV_SPAN_A;
      moteRad[i] = ((i * 37) % 11) / 10;
      motePhase[i] = (i * 1.13) % TWO_PI;
    }

    const loadProg = new Float32Array(LOAD_PULSES);
    for (let i = 0; i < LOAD_PULSES; i++) {
      loadProg[i] = i / LOAD_PULSES;
    }

    poolRef.current = {
      uProg,
      uRail,
      uSpeed,
      uLen,
      lProg,
      lSpeed,
      lOffset,
      moteAngle,
      moteRad,
      motePhase,
      loadProg,
      ptA: { x: 0, y: 0 },
      ptB: { x: 0, y: 0 },
    };
  }

  const targetRef = useRef({
    pvV,
    powerW,
    chargeA,
    battV,
    phase: phase ?? 'night',
    loadOn,
    chargeBlocked,
    stale,
    reduceMotion,
    cutoffV,
    floatV,
    chargeV,
  });

  targetRef.current.pvV = pvV;
  targetRef.current.powerW = powerW;
  targetRef.current.chargeA = chargeA;
  targetRef.current.battV = battV;
  targetRef.current.phase = chargeBlocked ? 'blocked' : phase ?? 'night';
  targetRef.current.loadOn = loadOn;
  targetRef.current.chargeBlocked = chargeBlocked;
  targetRef.current.stale = stale;
  targetRef.current.reduceMotion = reduceMotion;
  targetRef.current.cutoffV = cutoffV;
  targetRef.current.floatV = floatV;
  targetRef.current.chargeV = chargeV;

  const simRef = useRef({
    pvNorm: clamp01(pvV / 50),
    powerNorm: clamp01(powerW / 450),
    chargeNorm: clamp01(chargeA / 30),
    battNorm: battScaleNorm(battV, cutoffV, chargeV),
    time: 0,
    irisAngle: 0,
  });

  const drawSingleFrameRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let inViewport = true;
    let docVisible = !document.hidden;
    let rafId = 0;
    let lastTs = 0;

    let cachedKey = '';
    let ambientGrad: CanvasGradient | null = null;
    let coreFaceGrad: CanvasGradient | null = null;

    const syncSize = () => {
      const rect = wrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextW = Math.round(rect.width);
      const nextH = Math.round(rect.height);
      if (nextW === width && nextH === height && nextDpr === dpr) return;
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cachedKey = '';
    };

    const renderFrame = (dt: number) => {
      if (width <= 0 || height <= 0) return;
      const t = targetRef.current;
      const s = simRef.current;
      const pool = poolRef.current!;

      const k = dt > 0 ? 1 - Math.exp(-dt * 4.5) : 1;
      const targetPvNorm = clamp01(t.pvV / 50);
      const targetPowerNorm = clamp01(t.powerW / 450);
      const targetChargeNorm = clamp01(t.chargeA / 30);
      const targetBattNorm = battScaleNorm(t.battV, t.cutoffV, t.chargeV);

      s.pvNorm += (targetPvNorm - s.pvNorm) * k;
      s.powerNorm += (targetPowerNorm - s.powerNorm) * k;
      s.chargeNorm += (targetChargeNorm - s.chargeNorm) * k;
      s.battNorm += (targetBattNorm - s.battNorm) * k;

      const isNight = t.phase === 'night';
      const isBlocked = t.chargeBlocked || t.phase === 'blocked';
      const isCharging = !isNight && !isBlocked && (t.chargeA > 0.04 || t.powerW > 1);
      const motionScale = t.stale ? 0.16 : 1;

      if (dt > 0 && !t.reduceMotion) {
        s.time = (s.time + dt * motionScale) % 3600;
        const irisSpeed = isCharging ? 0.35 + s.chargeNorm * 0.9 : 0;
        s.irisAngle = (s.irisAngle + dt * irisSpeed * motionScale) % TWO_PI;
      }

      const palKey = t.stale ? 'stale' : t.phase;
      const pal = PALETTES[palKey] || PALETTES.night;
      const pvPal = t.stale
        ? PALETTES.stale
        : isNight
          ? PALETTES.night
          : isBlocked
            ? PALETTES.blocked
            : PALETTES.bulk;
      const loadPal = t.loadOn
        ? t.stale
          ? PALETTES.stale
          : LOAD_ON_PAL
        : LOAD_OFF_PAL;

      const w = width;
      const h = height;
      const cx = w * 0.5;

      // Geometria calibrata e proporzionale
      const pvApexY = h * 0.102;
      const pvR = Math.min(w * 0.36, h * 0.258);
      const pvCy = pvApexY + pvR;
      const pvBandHalf = 7;

      const mpptY = h * MPPT_Y_RATIO;
      const mpptR = 20;

      const battY = h * BATT_Y_RATIO;
      const coreR = Math.min(w * 0.166, h * 0.125);
      const tickInR = coreR + 6;
      const tickOutMajor = coreR + 12;
      const tickOutMinor = coreR + 9;

      const busY = h * BUS_Y_RATIO;
      const busTapY = battY + coreR + 1;
      const splitY = busTapY + Math.max(14, (busY - busTapY) * 0.44);
      const branchDx = Math.min(88, Math.max(66, w * 0.235));
      const loadX = cx - branchDx;
      const gateX = cx + branchDx;
      const nodeR = 13;

      const gradKey = `${w}x${h}:${palKey}`;
      if (cachedKey !== gradKey) {
        cachedKey = gradKey;
        ambientGrad = ctx.createRadialGradient(cx, battY, coreR * 0.3, cx, battY, Math.max(w, h) * 0.65);
        ambientGrad.addColorStop(0, `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, ${isNight ? 0.085 : 0.11})`);
        ambientGrad.addColorStop(0.45, `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, 0.025)`);
        ambientGrad.addColorStop(1, 'rgba(5, 5, 6, 0)');

        coreFaceGrad = ctx.createLinearGradient(cx, battY - coreR, cx, battY + coreR);
        coreFaceGrad.addColorStop(0, '#11131A');
        coreFaceGrad.addColorStop(0.55, '#090A0E');
        coreFaceGrad.addColorStop(1, '#06070A');
      }

      // ── 1. Fondo OLED puro + atmosfera radiale soffusa ──
      ctx.fillStyle = '#050506';
      ctx.fillRect(0, 0, w, h);

      if (ambientGrad) {
        ctx.fillStyle = ambientGrad;
        ctx.fillRect(0, 0, w, h);
      }

      // ── 2. Camera ottica: anelli concentrici di sfondo e reticolo calibrato ──
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, battY, coreR + 28, -Math.PI * 0.90, -Math.PI * 0.10);
      ctx.stroke();

      ctx.setLineDash([2, 6]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.beginPath();
      ctx.arc(cx, battY, coreR + 39, Math.PI * 0.18, Math.PI * 0.82);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Tacche laterali di misura + croci di registro + asse superiore pulito
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.085)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, 18);
      ctx.lineTo(cx, pvApexY - 14);
      for (let i = 1; i <= 11; i++) {
        const y = Math.round((h * i) / 12) + 0.5;
        const tw = i === 6 ? 8 : 4;
        ctx.moveTo(8, y);
        ctx.lineTo(8 + tw, y);
        ctx.moveTo(w - 8, y);
        ctx.lineTo(w - 8 - tw, y);
      }
      const m = 10;
      const arm = 3.5;
      ctx.moveTo(m - arm, m); ctx.lineTo(m + arm, m);
      ctx.moveTo(m, m - arm); ctx.lineTo(m, m + arm);
      ctx.moveTo(w - m - arm, m); ctx.lineTo(w - m + arm, m);
      ctx.moveTo(w - m, m - arm); ctx.lineTo(w - m, m + arm);
      ctx.moveTo(m - arm, h - m); ctx.lineTo(m + arm, h - m);
      ctx.moveTo(m, h - m - arm); ctx.lineTo(m, h - m + arm);
      ctx.moveTo(w - m - arm, h - m); ctx.lineTo(w - m + arm, h - m);
      ctx.moveTo(w - m, h - m - arm); ctx.lineTo(w - m, h - m + arm);
      ctx.stroke();

      // ── 3. Collettore solare PV (estremità nette allineate alle celle) ──
      const pvOuterR = pvR + pvBandHalf;
      const pvInnerR = pvR - pvBandHalf;

      // Alone superiore dolce con lineCap 'butt' (nessun rigonfiamento alle estremità)
      ctx.lineCap = 'butt';
      ctx.strokeStyle = isNight ? 'rgba(129, 140, 248, 0.08)' : pvPal.faint;
      ctx.lineWidth = pvBandHalf * 2 + 8;
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvR, PV_START_A, PV_END_A);
      ctx.stroke();

      // Corpo vetro scuro del collettore
      ctx.fillStyle = '#0D0F15';
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvOuterR, PV_START_A, PV_END_A, false);
      ctx.arc(cx, pvCy, pvInnerR, PV_END_A, PV_START_A, true);
      ctx.closePath();
      ctx.fill();

      // Bordi esterno ed interno
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvOuterR, PV_START_A, PV_END_A);
      ctx.stroke();

      ctx.strokeStyle = isNight ? 'rgba(129, 140, 248, 0.25)' : pvPal.dim;
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvInnerR, PV_START_A, PV_END_A);
      ctx.stroke();

      // Divisori celle fotovoltaiche (12 segmenti nitidi)
      const cellCount = 12;
      ctx.strokeStyle = isNight ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.15)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= cellCount; i++) {
        const a = PV_START_A + (PV_SPAN_A * i) / cellCount;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        ctx.moveTo(cx + cosA * pvInnerR, pvCy + sinA * pvInnerR);
        ctx.lineTo(cx + cosA * pvOuterR, pvCy + sinA * pvOuterR);
      }
      ctx.stroke();

      // Arco di potenza attiva dentro il collettore
      const pvFillRatio = isNight
        ? Math.max(0.06, clamp01(s.pvNorm * 0.5))
        : Math.max(0.1, clamp01(s.pvNorm * 0.6 + s.powerNorm * 0.45));
      const pvHalfSpan = PV_SPAN_A * 0.5 * pvFillRatio;

      ctx.lineCap = 'round';
      ctx.strokeStyle = pvPal.dim;
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvR, PV_MID_A - pvHalfSpan, PV_MID_A + pvHalfSpan);
      ctx.stroke();

      ctx.strokeStyle = pvPal.solid;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, pvCy, pvR, PV_MID_A - pvHalfSpan, PV_MID_A + pvHalfSpan);
      ctx.stroke();

      // Scala graduata esterna sopra il collettore
      const scaleR1 = pvOuterR + 4;
      const scaleR2Min = pvOuterR + 7;
      const scaleR2Maj = pvOuterR + 10;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 1;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let i = 0; i <= 16; i++) {
        const a = PV_START_A + (PV_SPAN_A * i) / 16;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const r2 = i % 4 === 0 ? scaleR2Maj : scaleR2Min;
        ctx.moveTo(cx + cosA * scaleR1, pvCy + sinA * scaleR1);
        ctx.lineTo(cx + cosA * r2, pvCy + sinA * r2);
      }
      ctx.stroke();

      // Tappi di chiusura geometrici netti alle estremità dell'arco PV
      const leftCos = Math.cos(PV_START_A);
      const leftSin = Math.sin(PV_START_A);
      const rightCos = Math.cos(PV_END_A);
      const rightSin = Math.sin(PV_END_A);

      ctx.strokeStyle = pvPal.soft;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx + leftCos * (pvInnerR - 2), pvCy + leftSin * (pvInnerR - 2));
      ctx.lineTo(cx + leftCos * (pvOuterR + 2), pvCy + leftSin * (pvOuterR + 2));
      ctx.moveTo(cx + rightCos * (pvInnerR - 2), pvCy + rightSin * (pvInnerR - 2));
      ctx.lineTo(cx + rightCos * (pvOuterR + 2), pvCy + rightSin * (pvOuterR + 2));
      ctx.stroke();

      // ── 4. Condotti ottici simmetrici (PV → MPPT) lungo curve di Bézier cubiche ──
      const railAngles = [
        PV_START_A + PV_SPAN_A * 0.08,
        PV_START_A + PV_SPAN_A * 0.32,
        PV_START_A + PV_SPAN_A * 0.68,
        PV_START_A + PV_SPAN_A * 0.92,
      ];
      const intakeXOffset = [-11, -4, 4, 11];
      const intakeY = mpptY - mpptR + 1;

      const railP0x = [0, 0, 0, 0];
      const railP0y = [0, 0, 0, 0];
      const railP1x = [0, 0, 0, 0];
      const railP1y = [0, 0, 0, 0];
      const railP2x = [0, 0, 0, 0];
      const railP2y = [0, 0, 0, 0];
      const railP3x = [0, 0, 0, 0];
      const railP3y = [0, 0, 0, 0];

      ctx.strokeStyle = isNight ? 'rgba(129, 140, 248, 0.16)' : pvPal.dim;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let i = 0; i < RAIL_COUNT; i++) {
        const a = railAngles[i];
        const p0x = cx + Math.cos(a) * pvInnerR;
        const p0y = pvCy + Math.sin(a) * pvInnerR;
        const p3x = cx + intakeXOffset[i];
        const p3y = intakeY;
        const dropY = p3y - p0y;
        const p1x = p0x + (p3x - p0x) * 0.22;
        const p1y = p0y + dropY * 0.62;
        const p2x = p3x;
        const p2y = p3y - Math.max(10, dropY * 0.42);

        railP0x[i] = p0x; railP0y[i] = p0y;
        railP1x[i] = p1x; railP1y[i] = p1y;
        railP2x[i] = p2x; railP2y[i] = p2y;
        railP3x[i] = p3x; railP3y[i] = p3y;

        ctx.moveTo(p0x, p0y);
        ctx.bezierCurveTo(p1x, p1y, p2x, p2y, p3x, p3y);
      }
      ctx.stroke();

      // Punti di saldatura lungo la base interna del collettore
      ctx.fillStyle = isNight ? 'rgba(129, 140, 248, 0.45)' : pvPal.soft;
      ctx.beginPath();
      for (let i = 0; i < RAIL_COUNT; i++) {
        ctx.moveTo(railP0x[i] + 1.8, railP0y[i]);
        ctx.arc(railP0x[i], railP0y[i], 1.8, 0, TWO_PI);
      }
      ctx.fill();

      // ── 5. Canale regolato (MPPT → Batteria) ──
      const beamTop = mpptY + mpptR + 1;
      const beamBottom = battY - coreR - 2;
      const beamMidY = (beamTop + beamBottom) * 0.5;

      ctx.strokeStyle = isBlocked ? 'rgba(251, 113, 133, 0.16)' : 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 7, beamTop);
      ctx.lineTo(cx - 7, beamBottom);
      ctx.moveTo(cx + 7, beamTop);
      ctx.lineTo(cx + 7, beamBottom);
      ctx.stroke();

      if (isCharging) {
        if (t.stale) {
          ctx.setLineDash([3, 4]);
          ctx.strokeStyle = pal.soft;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx, beamTop);
          ctx.lineTo(cx, beamBottom);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = pal.glow;
          ctx.lineWidth = 8;
          ctx.beginPath();
          ctx.moveTo(cx, beamTop);
          ctx.lineTo(cx, beamBottom);
          ctx.stroke();

          ctx.strokeStyle = pal.soft;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx, beamTop);
          ctx.lineTo(cx, beamBottom);
          ctx.stroke();
        }
      } else if (!isBlocked) {
        ctx.strokeStyle = isNight ? 'rgba(129, 140, 248, 0.22)' : 'rgba(255, 255, 255, 0.12)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(cx, beamTop);
        ctx.lineTo(cx, beamBottom);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // ── 6. Particelle / Comete Fotoniche ──
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      if (isNight && !t.stale) {
        for (let i = 0; i < NIGHT_MOTES; i++) {
          const drift = t.reduceMotion ? 0 : Math.sin(s.time * 0.7 + pool.motePhase[i]);
          const a = pool.moteAngle[i] + drift * 0.02;
          const r = pvR + (pool.moteRad[i] - 0.5) * 14;
          const mx = cx + Math.cos(a) * r;
          const my = pvCy + Math.sin(a) * r;
          const alpha = 0.22 + 0.28 * (0.5 + 0.5 * Math.sin(s.time * 1.1 + pool.motePhase[i]));
          ctx.fillStyle = `rgba(129, 140, 248, ${alpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(mx, my, 1.35, 0, TWO_PI);
          ctx.fill();
        }
      } else if (isCharging || (isBlocked && t.pvV > 5)) {
        const activeUpper = t.stale
          ? 6
          : Math.max(8, Math.round(8 + s.powerNorm * (UPPER_PHOTONS - 8)));
        const upperSpeedMult = t.stale ? 0.18 : 0.65 + s.powerNorm * 1.35;

        ctx.lineCap = 'round';
        for (let i = 0; i < activeUpper; i++) {
          if (dt > 0 && !t.reduceMotion) {
            pool.uProg[i] = (pool.uProg[i] + pool.uSpeed[i] * upperSpeedMult * dt) % 1;
          }
          const ri = pool.uRail[i];
          const headT = pool.uProg[i];
          const tailT = Math.max(0, headT - pool.uLen[i] * (0.85 + s.powerNorm * 0.7));

          cubicPoint(
            headT,
            railP0x[ri], railP0y[ri],
            railP1x[ri], railP1y[ri],
            railP2x[ri], railP2y[ri],
            railP3x[ri], railP3y[ri],
            pool.ptA,
          );
          cubicPoint(
            tailT,
            railP0x[ri], railP0y[ri],
            railP1x[ri], railP1y[ri],
            railP2x[ri], railP2y[ri],
            railP3x[ri], railP3y[ri],
            pool.ptB,
          );

          ctx.strokeStyle = pvPal.soft;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(pool.ptB.x, pool.ptB.y);
          ctx.lineTo(pool.ptA.x, pool.ptA.y);
          ctx.stroke();

          ctx.fillStyle = pvPal.bright;
          ctx.beginPath();
          ctx.arc(pool.ptA.x, pool.ptA.y, 1.8, 0, TWO_PI);
          ctx.fill();
        }

        if (!isBlocked) {
          const activeLower = t.stale
            ? 3
            : Math.max(4, Math.round(4 + s.chargeNorm * (LOWER_PULSES - 4)));
          const lowerSpeedMult = t.stale ? 0.18 : 0.7 + s.chargeNorm * 1.5;
          const beamSpan = Math.max(12, beamBottom - beamTop);

          for (let i = 0; i < activeLower; i++) {
            if (dt > 0 && !t.reduceMotion) {
              pool.lProg[i] = (pool.lProg[i] + pool.lSpeed[i] * lowerSpeedMult * dt) % 1;
            }
            const lp = pool.lProg[i];
            const py = beamTop + lp * beamSpan;
            const px = cx + pool.lOffset[i] * (1 - lp * 0.45);
            const tailY = Math.max(beamTop, py - (6 + s.chargeNorm * 10));

            ctx.strokeStyle = pal.soft;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(px, tailY);
            ctx.lineTo(px, py);
            ctx.stroke();

            ctx.fillStyle = pal.bright;
            ctx.beginPath();
            ctx.arc(px, py, 1.6, 0, TWO_PI);
            ctx.fill();
          }

          if (!t.reduceMotion && !t.stale) {
            const rippleP = (s.time * (0.9 + s.chargeNorm * 1.4)) % 1;
            const rr = 4 + rippleP * 18;
            ctx.strokeStyle = `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, ${(0.42 * (1 - rippleP)).toFixed(2)})`;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(cx, beamBottom + 2, rr, Math.PI * 0.12, Math.PI * 0.88);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      // Micro-etichetta corrente di carica accanto al fascio regolato (solo se carica attiva)
      if (isCharging && t.chargeA > 0.04) {
        const badgeText = `+${t.chargeA.toFixed(1)} A`;
        const bx = cx + 16;
        const by = beamMidY;
        ctx.font = `600 9.5px ${MONO_FONT}`;
        const tw = ctx.measureText(badgeText).width;
        const pw = tw + 10;
        const ph = 16;
        ctx.fillStyle = 'rgba(11, 13, 19, 0.92)';
        ctx.strokeStyle = pal.dim;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.rect(bx, by - ph * 0.5, pw, ph);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = pal.solid;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + 5, by + 0.5);
      }

      // ── 7. Porta regolatore MPPT (iride ottagonale lavorata) ──
      ctx.fillStyle = isNight ? 'rgba(129, 140, 248, 0.08)' : pal.faint;
      traceChamferOctagon(ctx, cx, mpptY, mpptR + 5);
      ctx.fill();

      ctx.fillStyle = '#0B0D13';
      traceChamferOctagon(ctx, cx, mpptY, mpptR);
      ctx.fill();

      ctx.strokeStyle = pal.solid;
      ctx.lineWidth = 1.5;
      traceChamferOctagon(ctx, cx, mpptY, mpptR);
      ctx.stroke();

      if (isCharging && !t.stale) {
        ctx.strokeStyle = pal.soft;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(cx, mpptY, mpptR - 4.5, s.irisAngle, s.irisAngle + Math.PI * 0.65);
        ctx.moveTo(
          cx + Math.cos(s.irisAngle + Math.PI) * (mpptR - 4.5),
          mpptY + Math.sin(s.irisAngle + Math.PI) * (mpptR - 4.5),
        );
        ctx.arc(cx, mpptY, mpptR - 4.5, s.irisAngle + Math.PI, s.irisAngle + Math.PI * 1.65);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, mpptY, mpptR - 4.5, 0, TWO_PI);
        ctx.stroke();
      }

      ctx.fillStyle = isCharging ? pal.solid : isBlocked ? PALETTES.blocked.solid : pal.dim;
      ctx.beginPath();
      ctx.arc(cx - mpptR - 5, mpptY, 1.8, 0, TWO_PI);
      ctx.moveTo(cx + mpptR + 6.8, mpptY);
      ctx.arc(cx + mpptR + 5, mpptY, 1.8, 0, TWO_PI);
      ctx.fill();

      if (isBlocked) {
        const barY = mpptY + mpptR + 9;
        ctx.fillStyle = 'rgba(251, 113, 133, 0.16)';
        ctx.fillRect(cx - 28, barY - 3, 56, 6);
        ctx.strokeStyle = PALETTES.blocked.solid;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - 28, barY);
        ctx.lineTo(cx + 28, barY);
        ctx.stroke();
        ctx.lineCap = 'butt';
      }

      // ── 8. Nucleo Batteria 12V + marcatori reali di soglia ──
      const battTicks = 36;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= battTicks; i++) {
        const a = BATT_START_A + (BATT_SPAN_A * i) / battTicks;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const r2 = i % 6 === 0 ? tickOutMajor : tickOutMinor;
        ctx.moveTo(cx + cosA * tickInR, battY + sinA * tickInR);
        ctx.lineTo(cx + cosA * r2, battY + sinA * r2);
      }
      ctx.stroke();

      // Faccia in vetro ossidiana
      ctx.fillStyle = coreFaceGrad || '#0B0D12';
      ctx.beginPath();
      ctx.arc(cx, battY, coreR - 2, 0, TWO_PI);
      ctx.fill();

      const breath = t.reduceMotion ? 0.5 : 0.5 + 0.5 * Math.sin(s.time * (isCharging ? 2.4 : 1.1));
      ctx.fillStyle = `rgba(${pal.rgb.r}, ${pal.rgb.g}, ${pal.rgb.b}, ${(0.03 + breath * 0.03).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(cx, battY, coreR - 6, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, battY, coreR - 8, 0, TWO_PI);
      ctx.stroke();

      // Binario di fondo del livello di tensione
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(cx, battY, coreR, BATT_START_A, BATT_END_A);
      ctx.stroke();

      // Arco attivo arrotondato (tratteggiato se stale)
      const battSweep = Math.max(0.05, s.battNorm) * BATT_SPAN_A;
      const battTipA = BATT_START_A + battSweep;

      if (t.stale) {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = pal.solid;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, battY, coreR, BATT_START_A, battTipA);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = pal.dim;
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(cx, battY, coreR, BATT_START_A, battTipA);
        ctx.stroke();

        ctx.strokeStyle = pal.solid;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(cx, battY, coreR, BATT_START_A, battTipA);
        ctx.stroke();

        // Gemma luminosa sulla punta dell'arco attivo
        const tipX = cx + Math.cos(battTipA) * coreR;
        const tipY = battY + Math.sin(battTipA) * coreR;
        ctx.fillStyle = pal.glow;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 7, 0, TWO_PI);
        ctx.fill();

        ctx.fillStyle = pal.bright;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 2.8, 0, TWO_PI);
        ctx.fill();
      }
      ctx.lineCap = 'butt';

      // Marcatori reali delle soglie sul quadrante (STACCO, FLOAT, MAX)
      const drawThresholdTick = (volt: number, color: string, lenOut: number) => {
        const n = battScaleNorm(volt, t.cutoffV, t.chargeV);
        const a = BATT_START_A + n * BATT_SPAN_A;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx + cosA * (coreR - 4), battY + sinA * (coreR - 4));
        ctx.lineTo(cx + cosA * (coreR + lenOut), battY + sinA * (coreR + lenOut));
        ctx.stroke();
      };

      drawThresholdTick(t.cutoffV, CUTOFF_COLOR, 14);
      if (t.floatV > t.cutoffV && t.floatV < t.chargeV) {
        drawThresholdTick(t.floatV, FLOAT_MARK_COLOR, 11);
      }
      drawThresholdTick(t.chargeV, CHARGE_MARK_COLOR, 14);

      // Etichette discrete delle soglie min/max ai piedi del ferro di cavallo
      ctx.font = `600 8.5px ${MONO_FONT}`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(239, 68, 68, 0.78)';
      const cutX = cx + Math.cos(BATT_START_A) * (coreR + 18);
      const cutY = battY + Math.sin(BATT_START_A) * (coreR + 14);
      ctx.fillText(`${t.cutoffV.toFixed(1)}V`, cutX, cutY);

      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 184, 0, 0.75)';
      const maxX = cx + Math.cos(BATT_END_A) * (coreR + 18);
      const maxY = battY + Math.sin(BATT_END_A) * (coreR + 14);
      ctx.fillText(`${t.chargeV.toFixed(1)}V`, maxX, maxY);

      // ── 9. Topologia di scarica a due rami: LOAD (misurato) + CANCELLO (non misurato) ──
      const loadPts: ReadonlyArray<readonly [number, number]> = [
        [cx, busTapY],
        [cx, splitY],
        [loadX, splitY],
        [loadX, busY - nodeR - 2],
      ];
      const gatePts: ReadonlyArray<readonly [number, number]> = [
        [cx, busTapY],
        [cx, splitY],
        [gateX, splitY],
        [gateX, busY - nodeR - 2],
      ];

      // Ramo destro: CANCELLO (diretto 12V batteria, non misurato dall'MPPT)
      ctx.strokeStyle = 'rgba(155, 161, 174, 0.30)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(gatePts[0][0], gatePts[0][1]);
      for (let i = 1; i < gatePts.length; i++) ctx.lineTo(gatePts[i][0], gatePts[i][1]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Terminale CANCELLO (rombo smussato / quadrato tecnico tratteggiato)
      ctx.fillStyle = '#090A0E';
      ctx.strokeStyle = 'rgba(155, 161, 174, 0.48)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.rect(gateX - (nodeR - 2), busY - (nodeR - 2), (nodeR - 2) * 2, (nodeR - 2) * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(155, 161, 174, 0.55)';
      ctx.beginPath();
      ctx.arc(gateX, busY, 2.5, 0, TWO_PI);
      ctx.fill();

      // Etichetta CANCELLO (non misurato)
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = `600 9px ${MONO_FONT}`;
      ctx.fillStyle = 'rgba(155, 161, 174, 0.85)';
      ctx.fillText('CANCELLO 12V', gateX, busY + nodeR + 6);
      ctx.font = `500 7.5px ${MONO_FONT}`;
      ctx.fillStyle = 'rgba(155, 161, 174, 0.52)';
      ctx.fillText('NON MISURATO', gateX, busY + nodeR + 18);

      // Ramo sinistro: LOAD (uscita regolata Router 4G + Elfin)
      if (t.loadOn) {
        if (t.stale) {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = loadPal.soft;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(loadPts[0][0], loadPts[0][1]);
          for (let i = 1; i < loadPts.length; i++) ctx.lineTo(loadPts[i][0], loadPts[i][1]);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = loadPal.dim;
          ctx.lineWidth = 4;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(loadPts[0][0], loadPts[0][1]);
          for (let i = 1; i < loadPts.length; i++) ctx.lineTo(loadPts[i][0], loadPts[i][1]);
          ctx.stroke();

          ctx.strokeStyle = loadPal.soft;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(loadPts[0][0], loadPts[0][1]);
          for (let i = 1; i < loadPts.length; i++) ctx.lineTo(loadPts[i][0], loadPts[i][1]);
          ctx.stroke();
          ctx.lineJoin = 'miter';

          // Impulsi a capsula lungo il percorso verso LOAD (drenaggio lento di notte)
          const drainSpeed = isNight ? 0.30 : 0.44;
          ctx.lineCap = 'round';
          for (let i = 0; i < LOAD_PULSES; i++) {
            if (dt > 0 && !t.reduceMotion) {
              pool.loadProg[i] = (pool.loadProg[i] + dt * drainSpeed * motionScale) % 1;
            }
            const lp = pool.loadProg[i];
            polyPoint(loadPts, lp, pool.ptA);
            polyPoint(loadPts, Math.max(0, lp - 0.09), pool.ptB);
            ctx.strokeStyle = loadPal.bright;
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(pool.ptB.x, pool.ptB.y);
            ctx.lineTo(pool.ptA.x, pool.ptA.y);
            ctx.stroke();
          }
          ctx.lineCap = 'butt';
        }
      } else {
        // Interruttore meccanico aperto in rosso se LOAD è spento
        const segTop = splitY;
        const segBot = busY - nodeR - 2;
        const midY = (segTop + segBot) * 0.5;
        ctx.strokeStyle = LOAD_OFF_PAL.solid;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(loadPts[0][0], loadPts[0][1]);
        ctx.lineTo(loadPts[1][0], loadPts[1][1]);
        ctx.lineTo(loadPts[2][0], loadPts[2][1]);
        ctx.lineTo(loadX, midY - 6);
        ctx.moveTo(loadX, midY + 6);
        ctx.lineTo(loadX, segBot);
        ctx.moveTo(loadX, midY + 6);
        ctx.lineTo(loadX - 6, midY - 4);
        ctx.stroke();
      }

      // Onda vitale attorno al terminale LOAD quando acceso
      if (t.loadOn && !t.reduceMotion && !t.stale) {
        const pulseP = (s.time * (isNight ? 0.45 : 0.62)) % 1;
        const pr = nodeR + 1 + pulseP * 9;
        ctx.strokeStyle = `rgba(${loadPal.rgb.r}, ${loadPal.rgb.g}, ${loadPal.rgb.b}, ${(0.38 * (1 - pulseP)).toFixed(2)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(loadX, busY, pr, 0, TWO_PI);
        ctx.stroke();
      }

      // Terminale ottagonale LOAD
      ctx.fillStyle = loadPal.faint;
      traceChamferOctagon(ctx, loadX, busY, nodeR + 4);
      ctx.fill();

      ctx.fillStyle = '#0B0D12';
      traceChamferOctagon(ctx, loadX, busY, nodeR);
      ctx.fill();

      ctx.strokeStyle = loadPal.solid;
      ctx.lineWidth = 1.7;
      traceChamferOctagon(ctx, loadX, busY, nodeR);
      ctx.stroke();

      ctx.fillStyle = loadPal.bright;
      ctx.beginPath();
      ctx.arc(loadX, busY, t.loadOn ? 3.8 : 2.4, 0, TWO_PI);
      ctx.fill();

      // Etichetta LOAD
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = `600 9px ${MONO_FONT}`;
      ctx.fillStyle = t.loadOn ? 'rgba(246, 247, 250, 0.92)' : 'rgba(239, 68, 68, 0.92)';
      ctx.fillText(t.loadOn ? 'LOAD · ACCESA' : 'LOAD · SPENTA', loadX, busY + nodeR + 6);
      ctx.font = `500 7.5px ${MONO_FONT}`;
      ctx.fillStyle = isNight && t.loadOn ? 'rgba(52, 211, 153, 0.72)' : 'rgba(155, 161, 174, 0.70)';
      ctx.fillText(
        !t.loadOn
          ? 'SITO ISOLATO'
          : isNight
            ? 'ROUTER + ELFIN · FONDO'
            : 'ROUTER 4G + ELFIN',
        loadX,
        busY + nodeR + 18,
      );

      // Punto di derivazione centrale sotto il nucleo batteria
      ctx.fillStyle = '#0D0F15';
      ctx.strokeStyle = t.loadOn ? loadPal.soft : LOAD_OFF_PAL.soft;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(cx, busTapY, 4.0, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();

      // Micro-etichetta stato scarica sul nodo di diramazione quando di notte
      if (isNight && t.loadOn && !t.stale) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.font = `600 7.5px ${MONO_FONT}`;
        ctx.fillStyle = 'rgba(129, 140, 248, 0.78)';
        ctx.fillText('↓ SCARICA LENTA', cx, splitY - 5);
      }
    };

    const drawStatic = () => {
      syncSize();
      renderFrame(0);
    };
    drawSingleFrameRef.current = drawStatic;

    const shouldAnimate = () => inViewport && docVisible && !targetRef.current.reduceMotion;

    const loop = (ts: number) => {
      if (!shouldAnimate()) {
        rafId = 0;
        return;
      }
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;

      syncSize();
      renderFrame(dt);
      rafId = window.requestAnimationFrame(loop);
    };

    const startOrStop = () => {
      if (shouldAnimate()) {
        if (!rafId) {
          lastTs = 0;
          rafId = window.requestAnimationFrame(loop);
        }
      } else {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        drawStatic();
      }
    };

    const ro = new ResizeObserver(() => {
      drawStatic();
    });
    ro.observe(wrap);

    const io = new IntersectionObserver(
      (entries) => {
        inViewport = entries.some((e) => e.isIntersecting);
        startOrStop();
      },
      { threshold: 0.05 },
    );
    io.observe(wrap);

    const onVisibility = () => {
      docVisible = !document.hidden;
      startOrStop();
    };
    document.addEventListener('visibilitychange', onVisibility);

    startOrStop();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      drawSingleFrameRef.current = null;
    };
  }, []);

  useEffect(() => {
    drawSingleFrameRef.current?.();
  }, [pvV, powerW, chargeA, battV, phase, loadOn, chargeBlocked, stale, reduceMotion, cutoffV, floatV, chargeV]);

  const effectivePhase = chargeBlocked ? 'blocked' : phase;
  const phaseColor = stale ? 'var(--risk-caution)' : phaseColorVar(effectivePhase);

  return (
    <div ref={wrapRef} class={styles.canvasStage}>
      <canvas
        ref={canvasRef}
        class={styles.canvasEl}
        role="img"
        aria-label={`Flusso energetico: pannello ${fmtV(pvV, 1)}, potenza ${fmtW(powerW)}, batteria ${fmtV(battV)}, corrente carica ${fmtA(chargeA)}, uscita LOAD ${loadOn ? 'accesa' : 'spenta'}, motore cancello non misurato`}
      />
      <div class={styles.stageTopHud}>
        <div class={styles.hudMetric}>
          <span class="label-tech">PANNELLO PV</span>
          <span class={styles.hudValue}>{fmtV(pvV, 1)}</span>
        </div>
        <div class={`${styles.hudMetric} ${styles.hudMetricRight}`}>
          <span class="label-tech">POTENZA INGRESSO</span>
          <span class={styles.hudValue} style={{ color: 'var(--energy-solar)' }}>
            {fmtW(powerW)}
          </span>
        </div>
      </div>

      <span class={styles.mpptBadgeLabel} style={{ color: phaseColor }}>
        MPPT
      </span>

      <div class={styles.stageCenterReadout}>
        <span class={styles.coreSubTag}>NUCLEO 12V</span>
        <span class={styles.coreVolt}>{fmtV(battV)}</span>
        <span class={styles.coreAmp}>{chargeA >= 0 ? `+${fmtA(chargeA)}` : fmtA(chargeA)}</span>
      </div>
    </div>
  );
}
