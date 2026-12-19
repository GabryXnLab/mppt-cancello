import type {
  DeviceLimits,
  DeviceParamOption,
  DeviceParamSchema,
  ParamKind,
  RiskClass,
  Schemas,
} from '@/core/api/types';
import { fmtHhmm, fmtParamValue } from '@/core/format';

export const BASELINE_ID = 'baseline';
export const VALID_SLUG_RE = /^[a-z0-9-]{1,40}$/;

export interface ParamDescriptor {
  key: string;
  code: number | null;
  kind: ParamKind | 'raw';
  unit: string;
  min: number;
  max: number;
  step: number;
  effectiveMin: number;
  effectiveMax: number;
  current: number | null;
  relevant: boolean;
  relevantIf: unknown;
  riskClass: RiskClass;
  labelIt: string;
  note: string;
  values: DeviceParamOption[];
  fromSchema: boolean;
}

interface FallbackParamSpec {
  key: string;
  code: number;
  kind: ParamKind;
  unit: string;
  min: number;
  max: number;
  step: number;
  riskClass: RiskClass;
  labelIt: string;
  relevantIf?: unknown;
  note?: string;
  values?: DeviceParamOption[];
}

const BATTERY_TYPES: DeviceParamOption[] = [
  { value: 0, label: { it: 'Senza manutenzione (AGM)', en: 'Maintenance-free (AGM)' } },
  { value: 1, label: { it: 'Gel', en: 'Gel' } },
  { value: 2, label: { it: 'Acido libero', en: 'Flooded' } },
  { value: 3, label: { it: 'Litio', en: 'Lithium' } },
];

const OUTPUT_MODES: DeviceParamOption[] = [
  { value: 0, label: { it: 'Spenta', en: 'Off' } },
  { value: 1, label: { it: 'Automatica', en: 'Automatic' } },
  { value: 2, label: { it: 'A orario', en: 'Timed' } },
  { value: 3, label: { it: 'Crepuscolare', en: 'Dusk to dawn' } },
  { value: 4, label: { it: 'Controllo remoto', en: 'Remote control' } },
];

const SCHEDULE_FLAGS: DeviceParamOption[] = [
  { value: 1, label: { it: 'Fascia 1', en: 'Slot 1' } },
  { value: 2, label: { it: 'Fascia 2', en: 'Slot 2' } },
];

/** Dizionario di riserva usato quando GET /device/schema risponde 503. */
export const FALLBACK_PARAMS: FallbackParamSpec[] = [
  {
    key: 'battery_type',
    code: 0x09,
    kind: 'enum',
    unit: '',
    min: 0,
    max: 3,
    step: 1,
    riskClass: 'critical',
    labelIt: 'Tipo di batteria',
    values: BATTERY_TYPES,
  },
  {
    key: 'output_mode',
    code: 0x0c,
    kind: 'enum',
    unit: '',
    min: 0,
    max: 4,
    step: 1,
    riskClass: 'critical',
    labelIt: 'Modalità uscita DC',
    values: OUTPUT_MODES,
  },
  {
    key: 'schedule_flags',
    code: 0x12,
    kind: 'flags',
    unit: '',
    min: 0,
    max: 3,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Fasce orarie attive',
    relevantIf: { output_mode: 2 },
    values: SCHEDULE_FLAGS,
  },
  {
    key: 'charge_voltage',
    code: 0x21,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'danger',
    labelIt: 'Tensione di carica',
    relevantIf: 'manual_non_lithium',
    note: 'Ignorata con litio o riconoscimento automatico.',
  },
  {
    key: 'float_voltage',
    code: 0x22,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'danger',
    labelIt: 'Tensione di mantenimento',
  },
  {
    key: 'cutoff_voltage',
    code: 0x23,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'critical',
    labelIt: 'Stacco per batteria scarica',
  },
  {
    key: 'max_charge_current',
    code: 0x25,
    kind: 'ca',
    unit: 'A',
    min: 100,
    max: 10000,
    step: 1,
    riskClass: 'danger',
    labelIt: 'Corrente massima di carica',
  },
  {
    key: 'reconnect_voltage',
    code: 0x26,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'critical',
    labelIt: 'Riaggancio dopo lo stacco',
  },
  {
    key: 'overvoltage',
    code: 0x27,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'danger',
    labelIt: 'Protezione da sovratensione',
  },
  {
    key: 'overvoltage_recover',
    code: 0x28,
    kind: 'cv',
    unit: 'V',
    min: 0,
    max: 6000,
    step: 1,
    riskClass: 'danger',
    labelIt: 'Rientro da sovratensione',
  },
  {
    key: 'dusk_on_voltage',
    code: 0x29,
    kind: 'int',
    unit: 'V',
    min: 0,
    max: 999,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Crepuscolare: accensione',
    relevantIf: { output_mode: 3 },
  },
  {
    key: 'dusk_off_voltage',
    code: 0x2a,
    kind: 'int',
    unit: 'V',
    min: 0,
    max: 999,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Crepuscolare: spegnimento',
    relevantIf: { output_mode: 3 },
  },
  {
    key: 'delay_on',
    code: 0x2b,
    kind: 'int',
    unit: 's',
    min: 0,
    max: 999,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Ritardo di accensione',
    relevantIf: { output_mode: 3 },
  },
  {
    key: 'delay_off',
    code: 0x2c,
    kind: 'int',
    unit: 's',
    min: 0,
    max: 999,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Ritardo di spegnimento',
    relevantIf: { output_mode: 3 },
  },
  {
    key: 'slot1_on',
    code: 0x2d,
    kind: 'hhmm',
    unit: '',
    min: 0,
    max: 2359,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Fascia 1: accensione',
    relevantIf: { output_mode: 2 },
  },
  {
    key: 'slot1_off',
    code: 0x2e,
    kind: 'hhmm',
    unit: '',
    min: 0,
    max: 2359,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Fascia 1: spegnimento',
    relevantIf: { output_mode: 2 },
  },
  {
    key: 'slot2_on',
    code: 0x2f,
    kind: 'hhmm',
    unit: '',
    min: 0,
    max: 2359,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Fascia 2: accensione',
    relevantIf: { output_mode: 2 },
  },
  {
    key: 'slot2_off',
    code: 0x30,
    kind: 'hhmm',
    unit: '',
    min: 0,
    max: 2359,
    step: 1,
    riskClass: 'caution',
    labelIt: 'Fascia 2: spegnimento',
    relevantIf: { output_mode: 2 },
  },
];

const FALLBACK_BY_KEY = new Map(FALLBACK_PARAMS.map((p) => [p.key, p]));

export const PARAM_GROUPS: Array<{ id: string; title: string; keys: Set<string> }> = [
  {
    id: 'voltages',
    title: 'Soglie di tensione batteria',
    keys: new Set([
      'charge_voltage',
      'float_voltage',
      'cutoff_voltage',
      'reconnect_voltage',
      'overvoltage',
      'overvoltage_recover',
    ]),
  },
  {
    id: 'battery_load',
    title: 'Batteria, corrente e uscita DC',
    keys: new Set(['battery_type', 'output_mode', 'max_charge_current']),
  },
  {
    id: 'dusk',
    title: 'Crepuscolare e ritardi',
    keys: new Set(['dusk_on_voltage', 'dusk_off_voltage', 'delay_on', 'delay_off']),
  },
  {
    id: 'schedule',
    title: 'Fasce orarie uscita DC',
    keys: new Set(['schedule_flags', 'slot1_on', 'slot1_off', 'slot2_on', 'slot2_off']),
  },
];

export const RISK_RANK: Record<RiskClass, number> = {
  safe: 0,
  caution: 1,
  danger: 2,
  critical: 3,
};

export function normalizeRiskClass(cls: string | undefined | null): RiskClass {
  if (cls === 'safe' || cls === 'caution' || cls === 'danger' || cls === 'critical') {
    return cls;
  }
  return 'caution';
}

export function maxRiskClass(classes: RiskClass[]): RiskClass {
  let best: RiskClass = 'safe';
  for (const c of classes) {
    if (RISK_RANK[c] > RISK_RANK[best]) best = c;
  }
  return best;
}

export function descriptorFromSchemaParam(p: DeviceParamSchema): ParamDescriptor {
  return {
    key: p.key,
    code: p.code,
    kind: p.kind,
    unit: p.unit,
    min: p.min,
    max: p.max,
    step: p.step,
    effectiveMin: p.effective_min,
    effectiveMax: p.effective_max,
    current: p.current,
    relevant: p.relevant,
    relevantIf: p.relevant_if,
    riskClass: p.class,
    labelIt: p.label?.it || p.key,
    note: p.note || '',
    values: p.values || [],
    fromSchema: true,
  };
}

export function resolveParamDescriptor(
  key: string,
  schemaByKey: Map<string, DeviceParamSchema>,
  fallbackClass?: string,
): ParamDescriptor {
  const sp = schemaByKey.get(key);
  if (sp) return descriptorFromSchemaParam(sp);

  const fb = FALLBACK_BY_KEY.get(key);
  if (fb) {
    return {
      key: fb.key,
      code: fb.code,
      kind: fb.kind,
      unit: fb.unit,
      min: fb.min,
      max: fb.max,
      step: fb.step,
      effectiveMin: fb.min,
      effectiveMax: fb.max,
      current: null,
      relevant: true,
      relevantIf: fb.relevantIf ?? null,
      riskClass: fallbackClass ? normalizeRiskClass(fallbackClass) : fb.riskClass,
      labelIt: fb.labelIt,
      note: fb.note || '',
      values: fb.values || [],
      fromSchema: false,
    };
  }

  return {
    key,
    code: null,
    kind: 'raw',
    unit: '',
    min: 0,
    max: 65535,
    step: 1,
    effectiveMin: 0,
    effectiveMax: 65535,
    current: null,
    relevant: true,
    relevantIf: null,
    riskClass: normalizeRiskClass(fallbackClass),
    labelIt: key,
    note: '',
    values: [],
    fromSchema: false,
  };
}

export function formatDescriptorValue(raw: unknown, desc: ParamDescriptor): string {
  if (raw == null) return '—';
  if (desc.kind === 'raw') {
    if (typeof raw === 'object') return JSON.stringify(raw);
    return String(raw);
  }
  return fmtParamValue(raw, desc.kind, desc.unit, desc.values);
}

export function formatCodeHex(code: number | null): string | null {
  if (code == null) return null;
  return `0x${code.toString(16).toUpperCase().padStart(2, '0')}`;
}

const fullDateTimeFmt = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatProfileTimestamp(unixSec: number | null | undefined): string {
  if (!unixSec) return '—';
  return fullDateTimeFmt.format(new Date(unixSec * 1000));
}

export function sortProfiles(items: Schemas['Profile'][]): Schemas['Profile'][] {
  return [...items].sort((a, b) => {
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    if (a.id === BASELINE_ID) return -1;
    if (b.id === BASELINE_ID) return 1;
    const ta = a.updated_at ?? 0;
    const tb = b.updated_at ?? 0;
    if (tb !== ta) return tb - ta;
    return a.name.localeCompare(b.name, 'it');
  });
}

export function slugifyProfileName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function isValidHhmm(val: number): boolean {
  if (!Number.isInteger(val) || val < 0 || val > 2359) return false;
  const h = Math.floor(val / 100);
  const m = val % 100;
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

export function parseScaledInput(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  if (!clean) return null;
  const n = Number(clean);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export interface SignedDeltaInfo {
  text: string;
  direction: 'up' | 'down' | 'changed' | 'same';
}

export function computeSignedDelta(
  current: number | null | undefined,
  target: unknown,
  desc: ParamDescriptor,
): SignedDeltaInfo {
  if (current == null || typeof target !== 'number') {
    return { text: 'B2 N/D', direction: 'changed' };
  }
  if (current === target) {
    return { text: 'Allineato', direction: 'same' };
  }
  const diff = target - current;
  const sign = diff > 0 ? '+' : '−';
  const abs = Math.abs(diff);
  const direction = diff > 0 ? 'up' : 'down';

  switch (desc.kind) {
    case 'cv':
      return { text: `${sign}${(abs / 100).toFixed(2)} V`, direction };
    case 'ca':
      return { text: `${sign}${(abs / 100).toFixed(2)} A`, direction };
    case 'int':
      return { text: `${sign}${abs}${desc.unit ? ` ${desc.unit}` : ''}`, direction };
    case 'hhmm': {
      const curMin = Math.floor(current / 100) * 60 + (current % 100);
      const tgtMin = Math.floor(target / 100) * 60 + (target % 100);
      const dm = tgtMin - curMin;
      const s = dm > 0 ? '+' : '−';
      const am = Math.abs(dm);
      const h = Math.floor(am / 60);
      const m = am % 60;
      const dur = h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
      return { text: `${s}${dur}`, direction: dm >= 0 ? 'up' : 'down' };
    }
    case 'enum':
    case 'flags':
      return { text: 'Modifica', direction: 'changed' };
    default:
      return { text: `${sign}${abs}`, direction };
  }
}

export interface MatrixRow {
  key: string;
  desc: ParamDescriptor;
  targetRaw: unknown;
  targetFormatted: string;
  currentRaw: number | null;
  currentFormatted: string;
  isDelta: boolean;
  knownCurrent: boolean;
  delta: SignedDeltaInfo;
  riskClass: RiskClass;
  baselineRaw: unknown;
  baselineFormatted: string | null;
  differsFromBaseline: boolean;
  relevant: boolean;
  relevanceReason: string | null;
}

export function evaluateRelevanceInValues(
  desc: ParamDescriptor,
  values: Record<string, unknown>,
  schemaByKey: Map<string, DeviceParamSchema>,
): { relevant: boolean; reason: string | null } {
  const rel = desc.relevantIf;
  if (!rel) return { relevant: true, reason: null };

  const getNum = (k: string): number | null => {
    const v = values[k];
    if (typeof v === 'number') return v;
    const cur = schemaByKey.get(k)?.current;
    return typeof cur === 'number' ? cur : null;
  };

  if (typeof rel === 'object' && rel !== null && 'output_mode' in rel) {
    const reqMode = (rel as { output_mode: number }).output_mode;
    const mode = getNum('output_mode');
    if (mode !== null) {
      const relevant = mode === reqMode;
      const outDesc = resolveParamDescriptor('output_mode', schemaByKey);
      const modeName = outDesc.values.find((o) => o.value === reqMode)?.label.it || `modo ${reqMode}`;
      return {
        relevant,
        reason: relevant ? null : `Attivo solo con Modalità uscita = «${modeName}»`,
      };
    }
  }

  if (rel === 'manual_non_lithium') {
    const battType = getNum('battery_type');
    if (battType === 3) {
      return { relevant: false, reason: 'Ignorato dal regolatore con batteria Litio' };
    }
    if (!desc.relevant && desc.fromSchema) {
      return {
        relevant: false,
        reason: 'Ignorato con riconoscimento automatico tensione batteria',
      };
    }
  }

  if (!desc.relevant && desc.fromSchema) {
    return { relevant: false, reason: 'Ignorato nella configurazione corrente' };
  }
  return { relevant: true, reason: null };
}

export function buildComparisonMatrix(opts: {
  profile: Schemas['Profile'];
  baselineProfile: Schemas['Profile'] | null;
  schemaParams: DeviceParamSchema[] | null;
}): {
  deltaRows: MatrixRow[];
  alignedRows: MatrixRow[];
  unknownRows: MatrixRow[];
  omittedParams: ParamDescriptor[];
  diffAvailable: boolean;
} {
  const { profile, baselineProfile, schemaParams } = opts;
  const schemaByKey = new Map((schemaParams || []).map((p) => [p.key, p]));

  const diffList = Array.isArray(profile.diff) ? profile.diff : null;
  const diffAvailable = diffList !== null;
  const diffMap = new Map((diffList || []).map((d) => [d.key, d]));

  // Ordine canonico: schema (o dizionario fallback) seguito da eventuali chiavi extra
  const canonicalOrder = schemaParams?.length
    ? schemaParams.map((p) => p.key)
    : FALLBACK_PARAMS.map((p) => p.key);

  const presentKeys = new Set<string>(Object.keys(profile.values || {}));
  for (const d of diffList || []) {
    presentKeys.add(d.key);
  }

  const orderedKeys: string[] = [];
  for (const k of canonicalOrder) {
    if (presentKeys.has(k)) {
      orderedKeys.push(k);
    }
  }
  const extraKeys = [...presentKeys].filter((k) => !orderedKeys.includes(k)).sort();
  orderedKeys.push(...extraKeys);

  const deltaRows: MatrixRow[] = [];
  const alignedRows: MatrixRow[] = [];
  const unknownRows: MatrixRow[] = [];

  for (const key of orderedKeys) {
    const diffEntry = diffMap.get(key);
    const desc = resolveParamDescriptor(key, schemaByKey, diffEntry?.class);
    const targetRaw =
      Object.prototype.hasOwnProperty.call(profile.values, key)
        ? profile.values[key]
        : diffEntry?.profile;

    const targetFormatted = formatDescriptorValue(targetRaw, desc);

    let currentRaw: number | null = null;
    let knownCurrent = false;
    let isDelta = false;

    if (diffAvailable) {
      if (diffEntry) {
        isDelta = true;
        currentRaw = typeof diffEntry.current === 'number' ? diffEntry.current : desc.current;
        knownCurrent = typeof currentRaw === 'number';
      } else {
        isDelta = false;
        if (typeof desc.current === 'number') {
          currentRaw = desc.current;
          knownCurrent = true;
        } else if (typeof targetRaw === 'number') {
          currentRaw = targetRaw;
          knownCurrent = true;
        }
      }
    } else if (typeof desc.current === 'number') {
      currentRaw = desc.current;
      knownCurrent = true;
    }

    const currentFormatted = knownCurrent
      ? formatDescriptorValue(currentRaw, desc)
      : 'B2 non letta';

    const delta = diffAvailable
      ? isDelta
        ? computeSignedDelta(currentRaw, targetRaw, desc)
        : { text: 'Allineato', direction: 'same' as const }
      : { text: 'B2 N/D', direction: 'changed' as const };

    let baselineFormatted: string | null = null;
    let baselineRaw: unknown = undefined;
    let differsFromBaseline = false;

    if (baselineProfile && profile.id !== baselineProfile.id) {
      baselineRaw = baselineProfile.values?.[key];
      if (baselineRaw !== undefined) {
        baselineFormatted = formatDescriptorValue(baselineRaw, desc);
        differsFromBaseline = JSON.stringify(baselineRaw) !== JSON.stringify(targetRaw);
      }
    }

    const relevance = evaluateRelevanceInValues(desc, profile.values || {}, schemaByKey);

    const row: MatrixRow = {
      key,
      desc,
      targetRaw,
      targetFormatted,
      currentRaw,
      currentFormatted,
      isDelta,
      knownCurrent,
      delta,
      riskClass: desc.riskClass,
      baselineRaw,
      baselineFormatted,
      differsFromBaseline,
      relevant: relevance.relevant,
      relevanceReason: relevance.reason,
    };

    if (!diffAvailable) {
      unknownRows.push(row);
    } else if (isDelta) {
      deltaRows.push(row);
    } else {
      alignedRows.push(row);
    }
  }

  const omittedParams: ParamDescriptor[] = [];
  for (const k of canonicalOrder) {
    if (!presentKeys.has(k)) {
      omittedParams.push(resolveParamDescriptor(k, schemaByKey));
    }
  }

  return {
    deltaRows,
    alignedRows,
    unknownRows,
    omittedParams,
    diffAvailable,
  };
}

/**
 * Calcola i limiti effettivi guidati per l'editor profilo tenendo conto di `limits`
 * e dei valori accoppiati all'interno del profilo stesso (`cutoff_voltage`/`reconnect_voltage`,
 * `charge_voltage`/`overvoltage`, `max_charge_current`).
 */
export function computeProfileParamBounds(
  desc: ParamDescriptor,
  limits: DeviceLimits | undefined,
  schemaByKey: Map<string, DeviceParamSchema>,
  draftValues: Record<string, number>,
): { min: number; max: number; hint: string | null } {
  let min = desc.effectiveMin;
  let max = desc.effectiveMax;
  let hint: string | null = null;

  if (!limits) {
    return { min, max, hint };
  }

  const pickVal = (k: string): number | null => {
    if (typeof draftValues[k] === 'number') return draftValues[k];
    const cur = schemaByKey.get(k)?.current;
    return typeof cur === 'number' ? cur : null;
  };

  if (desc.key === 'cutoff_voltage') {
    const rec = pickVal('reconnect_voltage');
    const margin = limits.reconnect_margin_cv ?? 50;
    const hardMin = Math.max(desc.min, limits.cutoff_cv?.min ?? desc.min);
    const hardMax = Math.min(desc.max, limits.cutoff_cv?.max ?? desc.max);
    if (rec !== null) {
      min = hardMin;
      max = Math.min(hardMax, rec - margin - 1);
      if (max !== desc.effectiveMax) {
        hint = `Vincolo riaggancio profilo (−${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (desc.key === 'reconnect_voltage') {
    const cut = pickVal('cutoff_voltage');
    const margin = limits.reconnect_margin_cv ?? 50;
    if (cut !== null) {
      min = Math.max(desc.min, cut + margin + 1);
      max = desc.max;
      if (min !== desc.effectiveMin) {
        hint = `Vincolo stacco profilo (+${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (desc.key === 'charge_voltage') {
    const ov = pickVal('overvoltage');
    const margin = limits.overvoltage_margin_cv ?? 50;
    const hardMin = Math.max(desc.min, limits.charge_cv?.min ?? desc.min);
    const hardMax = Math.min(desc.max, limits.charge_cv?.max ?? desc.max);
    if (ov !== null) {
      min = hardMin;
      max = Math.min(hardMax, ov - margin - 1);
      if (max !== desc.effectiveMax) {
        hint = `Vincolo sovratensione profilo (−${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (desc.key === 'overvoltage') {
    const chg = pickVal('charge_voltage');
    const margin = limits.overvoltage_margin_cv ?? 50;
    if (chg !== null) {
      min = Math.max(desc.min, chg + margin + 1);
      max = desc.max;
      if (min !== desc.effectiveMin) {
        hint = `Vincolo carica profilo (+${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  }

  return { min, max, hint };
}

export function formatBoundsLabel(val: number, desc: ParamDescriptor): string {
  if (desc.kind === 'cv') return `${(val / 100).toFixed(2)} V`;
  if (desc.kind === 'ca') return `${(val / 100).toFixed(2)} A`;
  if (desc.kind === 'hhmm') return fmtHhmm(val);
  return desc.unit ? `${val} ${desc.unit}` : String(val);
}
