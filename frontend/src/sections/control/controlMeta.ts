import type {
  DeviceLimits,
  DeviceParamSchema,
  RiskClass,
  Role,
  Schemas,
  SettingsValuesDecoded,
} from '@/core/api/types';
import { fmtHhmm, fmtParamValue } from '@/core/format';

export const RULER_VOLTAGE_KEYS = [
  'overvoltage',
  'overvoltage_recover',
  'charge_voltage',
  'float_voltage',
  'reconnect_voltage',
  'cutoff_voltage',
] as const;

export type RulerVoltageKey = (typeof RULER_VOLTAGE_KEYS)[number];

export interface RulerKeyMeta {
  shortLabel: string;
  codeHex: string;
  accentVar: string;
  roleSummary: string;
}

export const RULER_META: Record<RulerVoltageKey, RulerKeyMeta> = {
  overvoltage: {
    shortLabel: 'Sovratensione',
    codeHex: '0x27',
    accentVar: 'var(--risk-danger)',
    roleSummary: 'Stacca protezione batteria alta',
  },
  overvoltage_recover: {
    shortLabel: 'Rientro sovrat.',
    codeHex: '0x28',
    accentVar: 'var(--risk-caution)',
    roleSummary: 'Ripristina dopo picco tensione',
  },
  charge_voltage: {
    shortLabel: 'Carica (Bulk/Abs)',
    codeHex: '0x21',
    accentVar: 'var(--energy-absorb)',
    roleSummary: 'Soglia assorbimento / carica',
  },
  float_voltage: {
    shortLabel: 'Mantenimento',
    codeHex: '0x22',
    accentVar: 'var(--energy-float)',
    roleSummary: 'Tensione di mantenimento (Float)',
  },
  reconnect_voltage: {
    shortLabel: 'Riaggancio',
    codeHex: '0x26',
    accentVar: 'var(--risk-caution)',
    roleSummary: 'Riaccende uscita dopo stacco',
  },
  cutoff_voltage: {
    shortLabel: 'Stacco batteria',
    codeHex: '0x23',
    accentVar: 'var(--risk-critical)',
    roleSummary: 'Stacca uscita LOAD · interblocco sito',
  },
};

export const RISK_RANK: Record<RiskClass, number> = {
  safe: 0,
  caution: 1,
  danger: 2,
  critical: 3,
};

export function requiredRoleForClass(cls: RiskClass): Role {
  return cls === 'danger' || cls === 'critical' ? 'admin' : 'operator';
}

export function maxRiskClass(classes: RiskClass[]): RiskClass {
  let best: RiskClass = 'safe';
  for (const c of classes) {
    if (RISK_RANK[c] > RISK_RANK[best]) best = c;
  }
  return best;
}

export function getParamDraftValue(
  param: DeviceParamSchema,
  drafts: Record<string, number>,
): number {
  if (Object.prototype.hasOwnProperty.call(drafts, param.key)) {
    return drafts[param.key];
  }
  if (typeof param.current === 'number') {
    return param.current;
  }
  return param.effective_min;
}

/**
 * Valuta se il parametro è pertinente considerando eventuali modifiche in bozza
 * (`output_mode` e `battery_type`) oltre allo stato corrente letto dal regolatore.
 */
export function evaluateParamRelevance(
  param: DeviceParamSchema,
  paramsByKey: Map<string, DeviceParamSchema>,
  drafts: Record<string, number>,
  settingsValues?: SettingsValuesDecoded | null,
): { relevant: boolean; reason: string | null } {
  const rel = param.relevant_if;
  if (!rel) return { relevant: true, reason: null };

  if (typeof rel === 'object' && rel !== null && 'output_mode' in rel) {
    const reqMode = (rel as { output_mode: number }).output_mode;
    const outputParam = paramsByKey.get('output_mode');
    const curMode = outputParam
      ? getParamDraftValue(outputParam, drafts)
      : typeof settingsValues?.output_mode === 'number'
        ? settingsValues.output_mode
        : null;

    if (curMode !== null) {
      const relevant = curMode === reqMode;
      const modeName =
        outputParam?.values.find((v) => v.value === reqMode)?.label.it || `modo ${reqMode}`;
      return {
        relevant,
        reason: relevant ? null : `Attivo solo con Modalità uscita = «${modeName}»`,
      };
    }
  }

  if (rel === 'manual_non_lithium') {
    const battParam = paramsByKey.get('battery_type');
    const battType = battParam
      ? getParamDraftValue(battParam, drafts)
      : typeof settingsValues?.battery_type === 'number'
        ? settingsValues.battery_type
        : null;
    const recognition =
      typeof settingsValues?.recognition === 'number' ? settingsValues.recognition : 1;

    if (battType !== null) {
      const relevant = battType !== 3 && recognition === 1;
      if (!relevant) {
        return {
          relevant: false,
          reason:
            battType === 3
              ? 'Ignorato dal regolatore con batteria Litio'
              : 'Ignorato con riconoscimento automatico tensione batteria',
        };
      }
      return { relevant: true, reason: null };
    }
  }

  if (!param.relevant) {
    return {
      relevant: false,
      reason: 'Ignorato nella configurazione corrente del regolatore',
    };
  }
  return { relevant: true, reason: null };
}

/**
 * Calcola i limiti effettivi tenendo conto dei margini incrociati fra bozze collegate
 * (es. se alzi prima riaggancio puoi alzare lo stacco nel medesimo piano).
 */
export function computeEffectiveBounds(
  param: DeviceParamSchema,
  limits: DeviceLimits | undefined,
  paramsByKey: Map<string, DeviceParamSchema>,
  drafts: Record<string, number>,
): { min: number; max: number; dynamicHint: string | null } {
  let min = param.effective_min;
  let max = param.effective_max;
  let dynamicHint: string | null = null;

  if (!limits) {
    return { min, max, dynamicHint };
  }

  const getVal = (key: string): number | null => {
    const p = paramsByKey.get(key);
    return p ? getParamDraftValue(p, drafts) : null;
  };

  if (param.key === 'cutoff_voltage') {
    const reconnect = getVal('reconnect_voltage');
    const margin = limits.reconnect_margin_cv ?? 50;
    const hardMin = Math.max(param.min, limits.cutoff_cv?.min ?? param.min);
    const hardMax = Math.min(param.max, limits.cutoff_cv?.max ?? param.max);
    if (reconnect !== null) {
      min = hardMin;
      max = Math.min(hardMax, reconnect - margin - 1);
      if (max !== param.effective_max) {
        dynamicHint = `Margine bozza riaggancio (−${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (param.key === 'reconnect_voltage') {
    const cutoff = getVal('cutoff_voltage');
    const margin = limits.reconnect_margin_cv ?? 50;
    if (cutoff !== null) {
      min = Math.max(param.min, cutoff + margin + 1);
      max = param.max;
      if (min !== param.effective_min) {
        dynamicHint = `Margine bozza stacco (+${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (param.key === 'charge_voltage') {
    const ov = getVal('overvoltage');
    const margin = limits.overvoltage_margin_cv ?? 50;
    const hardMin = Math.max(param.min, limits.charge_cv?.min ?? param.min);
    const hardMax = Math.min(param.max, limits.charge_cv?.max ?? param.max);
    if (ov !== null) {
      min = hardMin;
      max = Math.min(hardMax, ov - margin - 1);
      if (max !== param.effective_max) {
        dynamicHint = `Margine bozza sovratensione (−${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  } else if (param.key === 'overvoltage') {
    const charge = getVal('charge_voltage');
    const margin = limits.overvoltage_margin_cv ?? 50;
    if (charge !== null) {
      min = Math.max(param.min, charge + margin + 1);
      max = param.max;
      if (min !== param.effective_min) {
        dynamicHint = `Margine bozza carica (+${((margin + 1) / 100).toFixed(2)} V)`;
      }
    }
  }

  return { min, max, dynamicHint };
}

/**
 * Ordina i passi `write` in modo che l'allargamento di soglie accoppiate preceda il restringimento
 * (es. alzare `overvoltage` prima di alzare `charge_voltage`, alzare `reconnect_voltage` prima di `cutoff_voltage`).
 */
export function orderWriteBatch(
  entries: Array<{ param: DeviceParamSchema; value: number }>,
): Schemas['StepBody'][] {
  const byKey = new Map(entries.map((e) => [e.param.key, e]));
  const ordered: Array<{ param: DeviceParamSchema; value: number }> = [];
  const emitted = new Set<string>();

  const pushKey = (key: string) => {
    const item = byKey.get(key);
    if (item && !emitted.has(key)) {
      emitted.add(key);
      ordered.push(item);
    }
  };

  const ov = byKey.get('overvoltage');
  const chg = byKey.get('charge_voltage');
  if (ov && chg) {
    if (ov.value >= (ov.param.current ?? 0)) {
      pushKey('overvoltage');
      pushKey('charge_voltage');
    } else {
      pushKey('charge_voltage');
      pushKey('overvoltage');
    }
  }

  const rec = byKey.get('reconnect_voltage');
  const cut = byKey.get('cutoff_voltage');
  if (rec && cut) {
    if (rec.value >= (rec.param.current ?? 0)) {
      pushKey('reconnect_voltage');
      pushKey('cutoff_voltage');
    } else {
      pushKey('cutoff_voltage');
      pushKey('reconnect_voltage');
    }
  }

  for (const e of entries) {
    if (e.param.key !== 'output_mode') {
      pushKey(e.param.key);
    }
  }
  pushKey('output_mode');

  return ordered.map((item) => ({
    type: 'write',
    key: item.param.key,
    value: item.value,
  }));
}

export function isValidHhmm(val: number): boolean {
  if (!Number.isInteger(val) || val < 0 || val > 2359) return false;
  const h = Math.floor(val / 100);
  const m = val % 100;
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

export function parseVoltInputToCv(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  if (!clean) return null;
  const n = Number(clean);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function parseAmpInputToCa(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  if (!clean) return null;
  const n = Number(clean);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

// --- Decodifica e diff delle istantanee B2 (GET /settings/history) ---

const BATTERY_LABELS: Record<number, string> = {
  0: 'Senza manutenzione (AGM)',
  1: 'Gel',
  2: 'Acido libero',
  3: 'Litio',
};

const OUTPUT_MODE_LABELS: Record<number, string> = {
  0: 'Spenta',
  1: 'Automatica',
  2: 'A orario',
  3: 'Crepuscolare',
  4: 'Controllo remoto',
};

const BAUD_LABELS: Record<number, string> = {
  1: '1200 bps',
  2: '2400 bps',
  3: '4800 bps',
  4: '9600 bps',
};

const RECOGNITION_LABELS: Record<number, string> = {
  0: 'Automatico',
  1: 'Manuale',
};

interface DecodedFieldSpec {
  label: string;
  riskClass?: RiskClass;
  format: (val: unknown) => string;
}

const DECODED_FIELDS: Record<string, DecodedFieldSpec> = {
  battery_type: {
    label: 'Tipo di batteria',
    riskClass: 'critical',
    format: (v) => (typeof v === 'number' ? BATTERY_LABELS[v] ?? String(v) : '—'),
  },
  recognition: {
    label: 'Riconoscimento tensione',
    format: (v) => (typeof v === 'number' ? RECOGNITION_LABELS[v] ?? String(v) : '—'),
  },
  battery_count: {
    label: 'Numero batterie',
    format: (v) => (v == null ? '—' : String(v)),
  },
  output_mode: {
    label: 'Modalità uscita DC',
    riskClass: 'critical',
    format: (v) => (typeof v === 'number' ? OUTPUT_MODE_LABELS[v] ?? String(v) : '—'),
  },
  nominal_cv: {
    label: 'Tensione nominale',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  charge_cv: {
    label: 'Tensione di carica',
    riskClass: 'danger',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  float_cv: {
    label: 'Tensione di mantenimento',
    riskClass: 'danger',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  cutoff_cv: {
    label: 'Stacco per batteria scarica',
    riskClass: 'critical',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  reconnect_cv: {
    label: 'Riaggancio dopo stacco',
    riskClass: 'critical',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  overvoltage_cv: {
    label: 'Protezione sovratensione',
    riskClass: 'danger',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  overvoltage_recover_cv: {
    label: 'Rientro sovratensione',
    riskClass: 'danger',
    format: (v) => fmtParamValue(v, 'cv'),
  },
  max_charge_ca: {
    label: 'Corrente massima di carica',
    riskClass: 'danger',
    format: (v) => fmtParamValue(v, 'ca'),
  },
  hw_max_ca: {
    label: 'Limite hardware corrente',
    format: (v) => fmtParamValue(v, 'ca'),
  },
  working_ca: {
    label: 'Corrente nominale lavoro',
    format: (v) => fmtParamValue(v, 'ca'),
  },
  schedule_flags: {
    label: 'Fasce orarie attive',
    riskClass: 'caution',
    format: (v) => {
      if (typeof v !== 'number') return '—';
      const active: string[] = [];
      if ((v & 1) !== 0) active.push('Fascia 1');
      if ((v & 2) !== 0) active.push('Fascia 2');
      return active.length > 0 ? active.join(', ') : 'Nessuna';
    },
  },
  dusk_on_v: {
    label: 'Crepuscolare: accensione',
    riskClass: 'caution',
    format: (v) => fmtParamValue(v, 'int', 'V'),
  },
  dusk_off_v: {
    label: 'Crepuscolare: spegnimento',
    riskClass: 'caution',
    format: (v) => fmtParamValue(v, 'int', 'V'),
  },
  delay_on_s: {
    label: 'Ritardo accensione',
    riskClass: 'caution',
    format: (v) => fmtParamValue(v, 'int', 's'),
  },
  delay_off_s: {
    label: 'Ritardo spegnimento',
    riskClass: 'caution',
    format: (v) => fmtParamValue(v, 'int', 's'),
  },
  address: {
    label: 'Indirizzo bus RS485',
    format: (v) => (v == null ? '—' : String(v)),
  },
  baud_code: {
    label: 'Velocità seriale',
    format: (v) => (typeof v === 'number' ? BAUD_LABELS[v] ?? String(v) : '—'),
  },
  model_code: {
    label: 'Codice modello',
    format: (v) => (v == null ? '—' : String(v)),
  },
};

const SLOT_LABELS = [
  'Fascia 1: accensione',
  'Fascia 1: spegnimento',
  'Fascia 2: accensione',
  'Fascia 2: spegnimento',
];

function formatSlotItem(slot: unknown): string {
  if (!slot || typeof slot !== 'object') return '—';
  const s = slot as { hour?: unknown; minute?: unknown };
  if (typeof s.hour === 'number' && typeof s.minute === 'number') {
    return fmtHhmm(s.hour * 100 + s.minute);
  }
  return JSON.stringify(slot);
}

export interface SnapshotDiffEntry {
  field: string;
  label: string;
  beforeText: string;
  afterText: string;
  riskClass?: RiskClass;
}

export function diffDecodedSnapshots(
  newer: Record<string, unknown>,
  older: Record<string, unknown>,
): SnapshotDiffEntry[] {
  const diffs: SnapshotDiffEntry[] = [];
  const keys = new Set([...Object.keys(older), ...Object.keys(newer)]);

  for (const key of keys) {
    if (key === 'slots') {
      const oldSlots = Array.isArray(older.slots) ? older.slots : [];
      const newSlots = Array.isArray(newer.slots) ? newer.slots : [];
      const count = Math.max(oldSlots.length, newSlots.length, 4);
      for (let i = 0; i < count; i++) {
        const prev = oldSlots[i];
        const next = newSlots[i];
        const prevText = formatSlotItem(prev);
        const nextText = formatSlotItem(next);
        if (prevText !== nextText) {
          diffs.push({
            field: `slots[${i}]`,
            label: SLOT_LABELS[i] ?? `Fascia slot ${i + 1}`,
            beforeText: prevText,
            afterText: nextText,
            riskClass: 'caution',
          });
        }
      }
      continue;
    }

    const oldVal = older[key];
    const newVal = newer[key];
    if (JSON.stringify(oldVal) === JSON.stringify(newVal)) continue;

    const spec = DECODED_FIELDS[key];
    diffs.push({
      field: key,
      label: spec?.label ?? key,
      beforeText: spec ? spec.format(oldVal) : formatFallback(oldVal),
      afterText: spec ? spec.format(newVal) : formatFallback(newVal),
      riskClass: spec?.riskClass,
    });
  }

  return diffs;
}

function formatFallback(v: unknown): string {
  if (v == null) return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export interface DecodedSummaryItem {
  key: string;
  label: string;
  valueText: string;
}

export function summarizeDecodedSnapshot(decoded: Record<string, unknown>): DecodedSummaryItem[] {
  const out: DecodedSummaryItem[] = [];
  const orderedKeys = Object.keys(DECODED_FIELDS);

  for (const key of orderedKeys) {
    if (!(key in decoded)) continue;
    const spec = DECODED_FIELDS[key];
    out.push({
      key,
      label: spec.label,
      valueText: spec.format(decoded[key]),
    });
  }

  if (Array.isArray(decoded.slots)) {
    decoded.slots.forEach((slot, idx) => {
      out.push({
        key: `slots[${idx}]`,
        label: SLOT_LABELS[idx] ?? `Fascia slot ${idx + 1}`,
        valueText: formatSlotItem(slot),
      });
    });
  }

  for (const key of Object.keys(decoded)) {
    if (key in DECODED_FIELDS || key === 'slots') continue;
    out.push({
      key,
      label: key,
      valueText: formatFallback(decoded[key]),
    });
  }

  return out;
}
