import type { DeviceCommandSchema, DeviceParamSchema, RiskClass, Schemas } from '@/core/api/types';
import { fmtHhmm, fmtParamValue } from '@/core/format';

export type FlowLabTab = 'macros' | 'scripts';

export type Macro = Schemas['Macro'];
export type MacroItem = Schemas['MacroItem'];
export type MacroStep = Schemas['MacroStep'];
export type MacroDryRun = Schemas['MacroDryRun'];
export type Script = Schemas['Script'];
export type ScriptItem = Schemas['ScriptItem'];
export type ScriptCheck = Schemas['ScriptCheck'];
export type ScriptDryRun = Schemas['ScriptDryRun'];
export type Trigger = Schemas['Trigger'];
export type Condition = Schemas['Condition'];
export type Permissions = Schemas['Permissions'];
export type Series = Schemas['Series'];
export type Op = Schemas['Op'];
export type Phase = Schemas['Phase'];
export type StatusByte = Schemas['StatusByte'];
export type Priority = Schemas['Priority'];
export type RunRecord = Schemas['Run'];

/** Forma reale restituita da `/macros/{id}/runs` e `/scripts/{id}/runs` sul backend. */
export interface NormalizedRun {
  id: number;
  ts: number;
  outcome: string;
  detail: string | null;
  actionIds: number[];
}

export interface RhaiErrorPosition {
  line: number;
  col: number | null;
}

export interface MacroTemplate {
  id: string;
  title: string;
  badge: string;
  risk: RiskClass;
  summary: string;
  macro: Omit<Macro, 'id'> & { suggestedId: string };
}

export interface ScriptTemplate {
  id: string;
  title: string;
  badge: string;
  requiresAdmin: boolean;
  summary: string;
  script: Omit<Script, 'id'> & { suggestedId: string };
}

export const SERIES_META: Array<{ value: Series; label: string; unit: string; step: number }> = [
  { value: 'batt_v', label: 'Tensione batteria', unit: 'V', step: 0.05 },
  { value: 'pv_v', label: 'Tensione pannello', unit: 'V', step: 0.5 },
  { value: 'charge_a', label: 'Corrente di carica', unit: 'A', step: 0.1 },
  { value: 'temp_batt_c', label: 'Temperatura batteria', unit: '°C', step: 0.5 },
];

export const OP_OPTIONS: Array<{ value: Op; label: string }> = [
  { value: '<', label: '< (minore di)' },
  { value: '<=', label: '<= (minore o uguale)' },
  { value: '>', label: '> (maggiore di)' },
  { value: '>=', label: '>= (maggiore o uguale)' },
];

export const PHASE_OPTIONS: Array<{ value: Phase; label: string }> = [
  { value: 'night', label: 'Notte' },
  { value: 'bulk', label: 'Carica intensa (Bulk)' },
  { value: 'absorb', label: 'Assorbimento' },
  { value: 'float', label: 'Mantenimento (Float)' },
  { value: 'blocked', label: 'Bloccata' },
];

export const PRIORITY_OPTIONS: Array<{ value: Priority; label: string }> = [
  { value: 'low', label: 'Bassa' },
  { value: 'default', label: 'Normale' },
  { value: 'high', label: 'Alta' },
  { value: 'urgent', label: 'Urgente' },
];

export const STATUS_BYTE_BITS: Record<StatusByte, { label: string; bits: Array<{ bit: number; label: string }> }> = {
  alarms: {
    label: 'Allarmi (alarms)',
    bits: [
      { bit: 0, label: '0 · Riconoscimento batteria anomalo' },
      { bit: 1, label: '1 · Batteria scarica (stacco uscita)' },
      { bit: 2, label: '2 · Ventola guasta' },
      { bit: 3, label: '3 · Sovratemperatura regolatore' },
      { bit: 4, label: '4 · Corto o sovracorrente uscita DC' },
      { bit: 5, label: '5 · Guasto sensore interno A' },
      { bit: 6, label: '6 · Guasto sensore interno B' },
      { bit: 7, label: '7 · Guasto sensore esterno' },
    ],
  },
  charge: {
    label: 'Stato carica (charge)',
    bits: [
      { bit: 0, label: '0 · In carica' },
      { bit: 1, label: '1 · Equalizzazione' },
      { bit: 2, label: '2 · Inseguimento MPPT' },
      { bit: 3, label: '3 · Mantenimento (Float)' },
      { bit: 4, label: '4 · Limite di corrente attivo' },
      { bit: 5, label: '5 · Riduzione per temperatura' },
      { bit: 6, label: '6 · Carica bloccata da remoto' },
      { bit: 7, label: '7 · Sovratensione pannello' },
    ],
  },
  outputs: {
    label: 'Uscite (outputs)',
    bits: [
      { bit: 0, label: '0 · Relè di carica attivo' },
      { bit: 1, label: '1 · Uscita DC (LOAD) accesa' },
      { bit: 2, label: '2 · Ventola attiva' },
      { bit: 3, label: '3 · Riservato' },
      { bit: 4, label: '4 · Protezione sovraccarico uscita' },
      { bit: 5, label: '5 · Protezione sovratensione batteria' },
      { bit: 6, label: '6 · Riservato' },
      { bit: 7, label: '7 · Riservato' },
    ],
  },
};

export const FALLBACK_COMMANDS: DeviceCommandSchema[] = [
  {
    action: 5,
    key: 'backlight',
    class: 'safe',
    timed_only: false,
    label: { it: 'Retroilluminazione', en: 'Backlight' },
    note: 'Si spegne dopo 1 minuto.',
  },
  {
    action: 6,
    key: 'silence_buzzer',
    class: 'safe',
    timed_only: false,
    label: { it: 'Silenzia il cicalino', en: 'Silence buzzer' },
    note: 'Ritorna con un nuovo guasto.',
  },
  {
    action: 1,
    key: 'allow_charge',
    class: 'safe',
    timed_only: false,
    label: { it: 'Consenti la carica', en: 'Allow charging' },
    note: '',
  },
  {
    action: 2,
    key: 'block_charge',
    class: 'danger',
    timed_only: true,
    label: { it: 'Blocca la carica', en: 'Block charging' },
    note: 'Solo a tempo: alla scadenza riparte automaticamente.',
  },
  {
    action: 3,
    key: 'load_on',
    class: 'critical',
    timed_only: false,
    label: { it: "Accendi l'uscita DC", en: 'Switch DC output on' },
    note: 'Agisce solo con modalità uscita 4.',
  },
  {
    action: 4,
    key: 'load_off',
    class: 'critical',
    timed_only: true,
    label: { it: "Spegni l'uscita DC", en: 'Switch DC output off' },
    note: 'Bloccato su questo sito (router 4G ed Elfin su LOAD).',
  },
];

export const FALLBACK_PARAMS: DeviceParamSchema[] = [
  {
    key: 'float_voltage',
    code: 0x22,
    kind: 'cv',
    unit: 'V',
    min: 1000,
    max: 1600,
    step: 1,
    effective_min: 1350,
    effective_max: 1390,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'danger',
    label: { it: 'Tensione di mantenimento', en: 'Float voltage' },
    note: '',
    offset: 13,
    width: 2,
    values: [],
  },
  {
    key: 'charge_voltage',
    code: 0x21,
    kind: 'cv',
    unit: 'V',
    min: 1000,
    max: 1600,
    step: 1,
    effective_min: 1400,
    effective_max: 1470,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'danger',
    label: { it: 'Tensione di carica', en: 'Charge voltage' },
    note: 'Ignorata con litio o riconoscimento automatico.',
    offset: 11,
    width: 2,
    values: [],
  },
  {
    key: 'max_charge_current',
    code: 0x25,
    kind: 'ca',
    unit: 'A',
    min: 100,
    max: 6000,
    step: 100,
    effective_min: 100,
    effective_max: 6000,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'danger',
    label: { it: 'Corrente massima di carica', en: 'Maximum charge current' },
    note: '',
    offset: 19,
    width: 2,
    values: [],
  },
  {
    key: 'cutoff_voltage',
    code: 0x23,
    kind: 'cv',
    unit: 'V',
    min: 900,
    max: 1300,
    step: 1,
    effective_min: 1050,
    effective_max: 1180,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'critical',
    label: { it: 'Stacco per batteria scarica', en: 'Low-voltage cutoff' },
    note: '',
    offset: 15,
    width: 2,
    values: [],
  },
  {
    key: 'reconnect_voltage',
    code: 0x26,
    kind: 'cv',
    unit: 'V',
    min: 1000,
    max: 1450,
    step: 1,
    effective_min: 1150,
    effective_max: 1350,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'critical',
    label: { it: 'Riaggancio dopo lo stacco', en: 'Reconnect voltage' },
    note: '',
    offset: 25,
    width: 2,
    values: [],
  },
  {
    key: 'dusk_on_voltage',
    code: 0x29,
    kind: 'int',
    unit: 'V',
    min: 0,
    max: 30,
    step: 1,
    effective_min: 0,
    effective_max: 30,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'caution',
    label: { it: 'Crepuscolare: accensione', en: 'Dusk: switch-on' },
    note: 'Volt interi del pannello.',
    offset: 31,
    width: 2,
    values: [],
  },
  {
    key: 'dusk_off_voltage',
    code: 0x2a,
    kind: 'int',
    unit: 'V',
    min: 0,
    max: 30,
    step: 1,
    effective_min: 0,
    effective_max: 30,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'caution',
    label: { it: 'Crepuscolare: spegnimento', en: 'Dusk: switch-off' },
    note: 'Volt interi del pannello.',
    offset: 33,
    width: 2,
    values: [],
  },
  {
    key: 'slot1_on',
    code: 0x2d,
    kind: 'hhmm',
    unit: '',
    min: 0,
    max: 2359,
    step: 1,
    effective_min: 0,
    effective_max: 2359,
    current: null,
    relevant: true,
    relevant_if: null,
    class: 'caution',
    label: { it: 'Fascia 1: accensione', en: 'Slot 1: on' },
    note: '',
    offset: 39,
    width: 4,
    values: [],
  },
];

export function isValidFlowId(id: string): boolean {
  return /^[a-z0-9_-]{1,64}$/.test(id);
}

export function slugifyFlowId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'flusso-1';
}

export function makeUniqueId(base: string, existingIds: Set<string>): string {
  const clean = slugifyFlowId(base);
  if (!existingIds.has(clean)) return clean;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${clean.slice(0, 58)}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${clean.slice(0, 50)}-${Date.now() % 10000}`;
}

export function formatConditionSummary(c: Condition): string {
  switch (c.type) {
    case 'series': {
      const meta = SERIES_META.find((s) => s.value === c.series);
      return `${c.series} ${c.op} ${c.value}${meta ? ` ${meta.unit}` : ''}`;
    }
    case 'phase':
      return c.phases.length > 0 ? `fase ∈ [${c.phases.join(', ')}]` : 'nessuna fase selezionata';
    case 'bit': {
      const bitInfo = STATUS_BYTE_BITS[c.byte]?.bits.find((b) => b.bit === c.bit);
      const label = bitInfo ? bitInfo.label : `${c.byte}[${c.bit}]`;
      return `${c.byte}.${c.bit} (${label.replace(/^\d+ · /, '')}) = ${c.set !== false ? 'attivo' : 'spento'}`;
    }
    case 'hours':
      return `ora locale ∈ [${String(c.from).padStart(2, '0')}:00, ${String(c.to).padStart(2, '0')}:00)`;
  }
}

export function formatTriggerSummary(t: Trigger): string {
  switch (t.type) {
    case 'threshold': {
      const meta = SERIES_META.find((s) => s.value === t.series);
      const unit = meta ? ` ${meta.unit}` : '';
      const resetPart = t.reset != null ? ` · rientro ${t.reset}${unit}` : '';
      const forPart = t.for_s ? ` · ${t.for_s} s` : '';
      return `Soglia ${t.series} ${t.op} ${t.value}${unit}${resetPart}${forPart}`;
    }
    case 'bit':
      return `Bit ${t.byte}.${t.bit} = ${t.set !== false ? '1' : '0'}${t.for_s ? ` per ${t.for_s} s` : ''}`;
    case 'phase':
      return `Cambio fase ${t.from ?? 'qualsiasi'} → ${t.to ?? 'qualsiasi'}`;
    case 'no_data':
      return `Assenza campioni da ${t.for_s} s`;
    case 'cron':
      return `Cron (${t.cron})`;
    case 'event':
      return `Evento ${t.name}`;
  }
}

export function priorityLabel(p: Priority | string | undefined): string {
  switch (p) {
    case 'low':
      return 'Bassa';
    case 'high':
      return 'Alta';
    case 'urgent':
      return 'Urgente';
    default:
      return 'Normale';
  }
}

export function priorityColorVar(p: Priority | string | undefined): string {
  switch (p) {
    case 'urgent':
      return 'var(--risk-critical)';
    case 'high':
      return 'var(--risk-danger)';
    case 'low':
      return 'var(--ink-secondary)';
    default:
      return 'var(--energy-absorb)';
  }
}

export function formatStepValueForKey(
  key: string | null | undefined,
  val: unknown,
  params: DeviceParamSchema[],
): string {
  if (val === null || val === undefined) return '—';
  if (key) {
    const p = params.find((x) => x.key === key);
    if (p && (typeof val === 'number' || typeof val === 'string')) {
      return fmtParamValue(val, p.kind, p.unit, p.values);
    }
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0) return '—';
    return entries.map(([k, v]) => `${k}: ${String(v)}`).join(' · ');
  }
  return String(val);
}

export function describeMacroStep(
  step: MacroStep,
  commands: DeviceCommandSchema[],
  params: DeviceParamSchema[],
): { badge: string; title: string; detail: string; risk: RiskClass | 'neutral' } {
  switch (step.type) {
    case 'command': {
      const cmd = commands.find((c) => c.key === step.key);
      const dur = step.duration_s != null ? ` · durata ${step.duration_s} s` : '';
      return {
        badge: 'COMMAND',
        title: cmd?.label.it ?? step.key,
        detail: `${step.key}${dur}`,
        risk: cmd?.class ?? 'caution',
      };
    }
    case 'write': {
      const param = params.find((p) => p.key === step.key);
      const formatted = param
        ? fmtParamValue(step.value, param.kind, param.unit, param.values)
        : String(step.value);
      return {
        badge: 'WRITE',
        title: `${param?.label.it ?? step.key} → ${formatted}`,
        detail: `${step.key} = ${step.value} (raw)`,
        risk: param?.class ?? 'danger',
      };
    }
    case 'wait':
      return {
        badge: 'WAIT',
        title: `Attesa ${step.seconds} s`,
        detail: 'Pausa sequenziale prima del nodo successivo',
        risk: 'neutral',
      };
    case 'expect':
      return {
        badge: 'EXPECT',
        title: formatConditionSummary(step.condition),
        detail: 'Verifica lettura recente (arresta la macro se falsa)',
        risk: 'caution',
      };
    case 'notify':
      return {
        badge: 'NOTIFY',
        title: step.title || '(Senza titolo)',
        detail: `${priorityLabel(step.priority)}${step.body ? ` · ${step.body}` : ''}`,
        risk: step.priority === 'urgent' ? 'critical' : step.priority === 'high' ? 'danger' : 'safe',
      };
  }
}

export function validateMacroDraft(macro: Macro): string[] {
  const errors: string[] = [];
  if (!isValidFlowId(macro.id)) {
    errors.push('ID macro non valido: usa 1-64 caratteri tra a-z, 0-9, _ o -.');
  }
  if ((macro.name || '').length > 80) {
    errors.push('Il nome non può superare 80 caratteri.');
  }
  if (macro.steps.length === 0) {
    errors.push('Aggiungi almeno un nodo alla sequenza.');
  } else if (macro.steps.length > 50) {
    errors.push('Massimo 50 passi per macro.');
  }
  const hasDeviceStep = macro.steps.some((s) => s.type === 'command' || s.type === 'write');
  if (!hasDeviceStep) {
    errors.push('Il backend richiede almeno un passo COMMAND o WRITE nella macro.');
  }
  let waitSum = 0;
  macro.steps.forEach((s, idx) => {
    const pos = idx + 1;
    if (s.type === 'wait') {
      if (!Number.isFinite(s.seconds) || s.seconds < 1 || s.seconds > 600) {
        errors.push(`Passo ${pos} (WAIT): durata tra 1 e 600 secondi.`);
      } else {
        waitSum += s.seconds;
      }
    } else if (s.type === 'notify' && !s.title.trim()) {
      errors.push(`Passo ${pos} (NOTIFY): inserisci un titolo.`);
    } else if (s.type === 'expect') {
      if (s.condition.type === 'phase' && s.condition.phases.length === 0) {
        errors.push(`Passo ${pos} (EXPECT): seleziona almeno una fase.`);
      }
      if (s.condition.type === 'hours' && (s.condition.from > 23 || s.condition.to > 24)) {
        errors.push(`Passo ${pos} (EXPECT): intervallo orario non valido.`);
      }
    } else if (s.type === 'command' && s.key === 'block_charge' && (!s.duration_s || s.duration_s <= 0)) {
      errors.push(`Passo ${pos} (COMMAND): block_charge richiede duration_s > 0.`);
    }
  });
  if (waitSum > 600) {
    errors.push(`Somma delle attese (${waitSum} s) oltre il limite massimo di 600 s.`);
  }
  return errors;
}

export function validateScriptDraft(script: Script): string[] {
  const errors: string[] = [];
  if (!isValidFlowId(script.id)) {
    errors.push('ID script non valido: usa 1-64 caratteri tra a-z, 0-9, _ o -.');
  }
  if ((script.name || '').length > 80) {
    errors.push('Il nome non può superare 80 caratteri.');
  }
  if ((script.cooldown_s ?? 0) < 0) {
    errors.push('Il cooldown deve essere ≥ 0 s.');
  }
  if (!script.source.trim()) {
    errors.push('Il sorgente Rhai è vuoto.');
  } else if (new TextEncoder().encode(script.source).length > 16 * 1024) {
    errors.push('Il sorgente supera il tetto di 16 KB.');
  }
  const t = script.trigger;
  if (t.type === 'threshold') {
    if (!Number.isFinite(t.value)) {
      errors.push('Trigger soglia: valore non valido.');
    }
    if (t.reset != null && Number.isFinite(t.reset)) {
      const below = t.op === '<' || t.op === '<=';
      if ((below && t.reset < t.value) || (!below && t.reset > t.value)) {
        errors.push(`Trigger soglia: il rientro (${t.reset}) deve trovarsi dal lato opposto rispetto a ${t.value}.`);
      }
    }
    if ((t.for_s ?? 0) < 0) {
      errors.push('Trigger soglia: permanenza for_s deve essere ≥ 0.');
    }
  } else if (t.type === 'no_data' && t.for_s <= 0) {
    errors.push('Trigger assenza dati: for_s deve essere > 0.');
  } else if (t.type === 'cron') {
    const parts = t.cron.trim().split(/\s+/);
    if (parts.length !== 5) {
      errors.push('Trigger cron: servono esattamente 5 campi (min ora giorno mese g_sett).');
    }
  } else if (t.type === 'event') {
    if (!['link.', 'settings.external', 'action.'].some((p) => t.name.startsWith(p))) {
      errors.push('Trigger evento: deve iniziare con `link.`, `settings.external` o `action.`.');
    }
  }
  return errors;
}

/** Estrae riga e colonna dai messaggi di errore Rhai (es. `(line 4, position 12)`). */
export function parseRhaiErrorPosition(message: string | null | undefined): RhaiErrorPosition | null {
  if (!message) return null;
  const linePos = /\bline\s+(\d+)\s*,\s*(?:position|pos|col(?:umn)?)\s+(\d+)/i.exec(message);
  if (linePos) {
    return {
      line: Math.max(1, Number(linePos[1])),
      col: Math.max(1, Number(linePos[2])),
    };
  }
  const lineOnly = /\bline\s+(\d+)\b/i.exec(message);
  if (lineOnly) {
    return {
      line: Math.max(1, Number(lineOnly[1])),
      col: null,
    };
  }
  const colonPos = /(?:^|\s|\()(\d+):(\d+)(?:\)|:|\s|$)/.exec(message);
  if (colonPos) {
    return {
      line: Math.max(1, Number(colonPos[1])),
      col: Math.max(1, Number(colonPos[2])),
    };
  }
  return null;
}

export function normalizeRunItem(raw: unknown): NormalizedRun {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rawActionIds = r.action_ids;
  const actionIds: number[] = Array.isArray(rawActionIds)
    ? rawActionIds.filter((x): x is number => typeof x === 'number')
    : [];
  const outcome =
    typeof r.state === 'string'
      ? r.state
      : typeof r.decision === 'string'
        ? r.decision
        : 'unknown';
  return {
    id: typeof r.id === 'number' ? r.id : 0,
    ts: typeof r.ts === 'number' ? r.ts : 0,
    outcome,
    detail: typeof r.detail === 'string' && r.detail.trim() ? r.detail : null,
    actionIds,
  };
}

export function runOutcomeStyle(outcome: string): { label: string; color: string } {
  switch (outcome) {
    case 'applied':
    case 'ok':
    case 'fire':
    case 'fired':
      return { label: outcome === 'applied' ? 'Applicata' : 'Eseguito', color: 'var(--energy-float)' };
    case 'expect_failed':
    case 'unverified':
    case 'skipped':
    case 'cooldown':
      return {
        label: outcome === 'expect_failed' ? 'Expect falso' : outcome,
        color: 'var(--risk-caution)',
      };
    case 'rejected':
    case 'denied':
      return { label: 'Rifiutata', color: 'var(--risk-danger)' };
    case 'failed':
    case 'ko':
    case 'error':
      return { label: 'Fallita', color: 'var(--risk-critical)' };
    case 'running':
    case 'started':
      return { label: 'In corso', color: 'var(--energy-absorb)' };
    default:
      return { label: outcome, color: 'var(--ink-secondary)' };
  }
}

export function formatWriteInputToRaw(param: DeviceParamSchema, display: string): number | null {
  const trimmed = display.trim();
  if (!trimmed) return null;
  if (param.kind === 'hhmm') {
    const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
    if (match) {
      const h = Number(match[1]);
      const m = Number(match[2]);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 100 + m;
      return null;
    }
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 0 && n <= 2359 ? n : null;
  }
  const n = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  if (param.kind === 'cv' || param.kind === 'ca') {
    return Math.round(n * 100);
  }
  return Math.round(n);
}

export function formatRawToWriteInput(param: DeviceParamSchema, raw: number): string {
  if (param.kind === 'cv' || param.kind === 'ca') {
    return (raw / 100).toFixed(2);
  }
  if (param.kind === 'hhmm') {
    return fmtHhmm(raw);
  }
  return String(raw);
}

export const MACRO_TEMPLATES: MacroTemplate[] = [
  {
    id: 'diag-backlight',
    title: 'Diagnostica display e tensione',
    badge: 'SICURO · DIAGNOSTICA',
    risk: 'safe',
    summary: 'Accende la retroilluminazione, attende 5 s, verifica batt_v ≥ 11.8 V e invia notifica.',
    macro: {
      suggestedId: 'diagnostica-notifica',
      name: 'Diagnostica display e stato batteria',
      steps: [
        { type: 'command', key: 'backlight' },
        { type: 'wait', seconds: 5 },
        {
          type: 'expect',
          condition: { type: 'series', series: 'batt_v', op: '>=', value: 11.8 },
        },
        {
          type: 'notify',
          priority: 'default',
          title: 'Diagnostica cancello OK',
          body: 'Retroilluminazione attivata; batteria sopra la soglia di guardia (11,8 V).',
        },
      ],
    },
  },
  {
    id: 'silence-check',
    title: 'Silenzia cicalino e controllo allarmi',
    badge: 'SICURO · MANUTENZIONE',
    risk: 'safe',
    summary: 'Silenzia il cicalino, attende 5 s, verifica assenza di stacco batteria e notifica.',
    macro: {
      suggestedId: 'silenzia-e-verifica',
      name: 'Silenzia cicalino e controlla allarmi',
      steps: [
        { type: 'command', key: 'silence_buzzer' },
        { type: 'wait', seconds: 5 },
        {
          type: 'expect',
          condition: { type: 'bit', byte: 'alarms', bit: 1, set: false },
        },
        {
          type: 'notify',
          priority: 'default',
          title: 'Cicalino silenziato',
          body: 'Controllo completato senza bit di stacco batteria attivo.',
        },
      ],
    },
  },
  {
    id: 'pause-charge-5m',
    title: 'Sospensione carica a tempo (5 min)',
    badge: 'PERICOLO · ADMIN',
    risk: 'danger',
    summary: 'Blocca la carica per 300 s con verifica del bit remoto e notifica ad alta priorità.',
    macro: {
      suggestedId: 'sospendi-carica-5m',
      name: 'Sospendi carica per 5 minuti',
      steps: [
        { type: 'command', key: 'block_charge', duration_s: 300 },
        { type: 'wait', seconds: 10 },
        {
          type: 'expect',
          condition: { type: 'bit', byte: 'charge', bit: 6, set: true },
        },
        {
          type: 'notify',
          priority: 'high',
          title: 'Carica sospesa per 5 minuti',
          body: 'Blocco temporaneo attivo: ripartirà automaticamente allo scadere.',
        },
      ],
    },
  },
];

export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: 'batt-drop-watch',
    title: 'Controllo calo tensione su storico 1h',
    badge: 'SOLA NOTIFICA · OPERATOR+',
    requiresAdmin: false,
    summary: 'Confronta la tensione attuale con la serie `batt_v` dell’ultima ora e avvisa se cala rapido.',
    script: {
      suggestedId: 'controllo-tensione-1h',
      name: 'Controllo calo tensione ultima ora',
      trigger: {
        type: 'threshold',
        series: 'batt_v',
        op: '<',
        value: 12.1,
        reset: 12.4,
        for_s: 300,
      },
      conditions: [],
      cooldown_s: 1800,
      permissions: { may_command: false, may_write: false, may_touch_load: false },
      source: `// Controllo tensione batteria e deriva nell'ultima ora
let st = state();
if st == () {
  print("Nessun campione disponibile");
  return;
}

let h = history("batt_v", 3600);
let count = h.len();
print("Campioni 1h: " + count + " | batt_v=" + st.batt_v + " V | fase=" + st.phase);

if count > 1 {
  let delta = st.batt_v - h[0].v;
  if delta < -0.35 {
    notify("high", "Calo rapido batteria", "Variazione di " + delta + " V nell'ultima ora.");
    return;
  }
}

notify("default", "Batteria sotto soglia", "Tensione attuale " + st.batt_v + " V in fase " + st.phase + ".");`,
    },
  },
  {
    id: 'evening-solar-report',
    title: 'Riepilogo serale produzione solare',
    badge: 'CRON 19:00 · SOLA NOTIFICA',
    requiresAdmin: false,
    summary: 'Alle 19:00 legge stato e impostazioni B2 e manda un riepilogo della giornata.',
    script: {
      suggestedId: 'riepilogo-serale-solare',
      name: 'Riepilogo serale produzione',
      trigger: { type: 'cron', cron: '0 19 * * *' },
      conditions: [],
      cooldown_s: 3600,
      permissions: { may_command: false, may_write: false, may_touch_load: false },
      source: `// Riepilogo serale alle 19:00
let st = state();
let cfg = settings();
if st == () {
  print("Stato non disponibile");
  return;
}

let float_v = if cfg != () { cfg.float_voltage / 100.0 } else { 13.8 };
print("Fine giornata: batt=" + st.batt_v + " V | float=" + float_v + " V");

notify(
  "default",
  "Riepilogo solare cancello",
  "Batteria " + st.batt_v + " V (" + st.phase + ") · energia totale " + st.total_wh + " Wh."
);`,
    },
  },
  {
    id: 'night-silence-plan',
    title: 'Silenzia cicalino nelle ore notturne',
    badge: 'PIANO + APPLY · SOLO ADMIN',
    requiresAdmin: true,
    summary: 'Su bit di allarme tra le 22:00 e le 07:00 prepara `plan(...)` e chiama `apply(...)`.',
    script: {
      suggestedId: 'silenzia-cicalino-notte',
      name: 'Silenzia cicalino di notte',
      trigger: {
        type: 'bit',
        byte: 'alarms',
        bit: 0,
        set: true,
        for_s: 15,
      },
      conditions: [{ type: 'hours', from: 22, to: 7 }],
      cooldown_s: 3600,
      permissions: { may_command: true, may_write: false, may_touch_load: false },
      source: `// Richiede permesso may_command (solo admin)
let st = state();
if st == () { return; }

let p = plan(#{ type: "command", key: "silence_buzzer" });
print("Piano pronto: " + p.id + " classe=" + p.class);
apply(p);
notify("default", "Cicalino silenziato (notte)", "Eseguito comando silence_buzzer automatico.");`,
    },
  },
];

export const RHAI_HOST_API_DOCS: Array<{ signature: string; desc: string; snippet: string }> = [
  {
    signature: 'state()',
    desc: 'Mappa lettura attuale (batt_v, pv_v, charge_a, temp_batt_c, phase, alarms, charge_bits, output_bits, ts) o ()',
    snippet: 'let st = state();\n',
  },
  {
    signature: 'settings()',
    desc: 'Mappa impostazioni B2 in unità grezze (es. float_voltage: 1380) o ()',
    snippet: 'let cfg = settings();\n',
  },
  {
    signature: 'history(serie, s)',
    desc: 'Array #{t, v} negli ultimi s secondi (1..86400, max 1000 punti)',
    snippet: 'let h = history("batt_v", 3600);\n',
  },
  {
    signature: 'notify(prio, titolo, corpo)',
    desc: 'Accoda notifica ("low"|"default"|"high"|"urgent", max 5 per giro)',
    snippet: 'notify("default", "Titolo", "Dettaglio");\n',
  },
  {
    signature: 'plan(ask) / apply(piano)',
    desc: 'Prepara e accoda un piano command/write (richiede permessi admin)',
    snippet: 'let p = plan(#{ type: "command", key: "backlight" });\napply(p);\n',
  },
  {
    signature: 'print(msg) / now',
    desc: 'Scrive nella console log[] (max 50 righe) · costante Unix now',
    snippet: 'print("ts=" + now);\n',
  },
];
