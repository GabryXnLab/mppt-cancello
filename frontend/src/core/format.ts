import type { DeviceParamOption, ParamKind, RiskClass } from './api/types';
import type { Schemas } from '@api-schema';

const timeFmt = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

const dateTimeFmt = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function fmtV(v: number | null | undefined, digits = 2): string {
  if (v == null || Number.isNaN(v)) return '—';
  return `${v.toFixed(digits)} V`;
}

export function fmtA(a: number | null | undefined, digits = 2): string {
  if (a == null || Number.isNaN(a)) return '—';
  return `${a.toFixed(digits)} A`;
}

export function fmtW(w: number | null | undefined): string {
  if (w == null || Number.isNaN(w)) return '—';
  return `${Math.round(w)} W`;
}

export function fmtWh(wh: number | null | undefined): string {
  if (wh == null || Number.isNaN(wh)) return '—';
  if (Math.abs(wh) >= 1000) {
    return `${(wh / 1000).toFixed(2)} kWh`;
  }
  return `${Math.round(wh)} Wh`;
}

export function fmtTemp(c: number | null | undefined): string {
  if (c == null || Number.isNaN(c)) return '—';
  return `${c.toFixed(1)} °C`;
}

export function fmtAge(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return 'sconosciuta';
  if (seconds < 5) return 'adesso';
  if (seconds < 60) return `${Math.floor(seconds)} s fa`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} min fa`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hours < 24) return remMin > 0 ? `${hours} h ${remMin} m fa` : `${hours} h fa`;
  const days = Math.floor(hours / 24);
  return `${days} g ${hours % 24} h fa`;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return '—';
  const s = Math.floor(seconds);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m} m ${remS} s` : `${m} min`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h} h ${remM} m` : `${h} h`;
}

export function fmtTime(unixSec: number | null | undefined): string {
  if (!unixSec) return '—';
  return timeFmt.format(new Date(unixSec * 1000));
}

export function fmtDateTime(unixSec: number | null | undefined): string {
  if (!unixSec) return '—';
  return dateTimeFmt.format(new Date(unixSec * 1000));
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function fmtHhmm(val: number): string {
  const clamped = Math.max(0, Math.min(2359, Math.round(val)));
  const h = Math.floor(clamped / 100);
  const m = clamped % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function fmtParamValue(
  raw: unknown,
  kind?: ParamKind,
  unit?: string,
  options?: DeviceParamOption[],
): string {
  if (raw == null) return '—';
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (Number.isNaN(n)) return String(raw);
  switch (kind) {
    case 'cv':
      return `${(n / 100).toFixed(2)} V`;
    case 'ca':
      return `${(n / 100).toFixed(2)} A`;
    case 'hhmm':
      return fmtHhmm(n);
    case 'enum': {
      const opt = options?.find((o) => o.value === n);
      return opt ? opt.label.it : String(n);
    }
    case 'flags': {
      if (!options?.length) return `0x${n.toString(16)}`;
      const active = options.filter((o) => (n & o.value) !== 0).map((o) => o.label.it);
      return active.length > 0 ? active.join(', ') : 'Nessuna';
    }
    default:
      return unit ? `${n} ${unit}` : String(n);
  }
}

export function phaseLabel(phase: Schemas['Phase'] | null | undefined): string {
  switch (phase) {
    case 'night':
      return 'Notte';
    case 'bulk':
      return 'Carica intensa';
    case 'absorb':
      return 'Assorbimento';
    case 'float':
      return 'Mantenimento';
    case 'blocked':
      return 'Bloccata';
    default:
      return 'Sconosciuta';
  }
}

export function phaseColorVar(phase: Schemas['Phase'] | null | undefined): string {
  switch (phase) {
    case 'bulk':
      return 'var(--energy-solar)';
    case 'absorb':
      return 'var(--energy-absorb)';
    case 'float':
      return 'var(--energy-float)';
    case 'night':
      return 'var(--energy-night)';
    case 'blocked':
      return 'var(--risk-danger)';
    default:
      return 'var(--ink-secondary)';
  }
}

export function riskLabel(cls: RiskClass | string): string {
  switch (cls) {
    case 'safe':
      return 'Sicuro';
    case 'caution':
      return 'Cautela';
    case 'danger':
      return 'Pericolo';
    case 'critical':
      return 'Critico';
    default:
      return cls;
  }
}

export function riskColorVar(cls: RiskClass | string): string {
  switch (cls) {
    case 'safe':
      return 'var(--energy-float)';
    case 'caution':
      return 'var(--risk-caution)';
    case 'danger':
      return 'var(--risk-danger)';
    case 'critical':
      return 'var(--risk-critical)';
    default:
      return 'var(--ink-secondary)';
  }
}
