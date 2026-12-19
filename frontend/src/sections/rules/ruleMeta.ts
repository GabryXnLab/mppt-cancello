import type { DeviceCommandSchema, DeviceParamSchema, DeviceSchemaResponse, ParamKind, Schemas } from '@/core/api/types';
import {
  fmtA,
  fmtDuration,
  fmtParamValue,
  fmtTemp,
  fmtV,
  phaseColorVar,
  phaseLabel,
} from '@/core/format';
import { hasBit } from '@/core/state/bits';

export type Rule = Schemas['Rule'];
export type RuleItem = Schemas['RuleItem'];
export type Trigger = Schemas['Trigger'];
export type Condition = Schemas['Condition'];
export type RuleAction = Schemas['RuleAction'];
export type Permissions = Schemas['Permissions'];
export type Series = Schemas['Series'];
export type Op = Schemas['Op'];
export type StatusByte = Schemas['StatusByte'];
export type Phase = Schemas['Phase'];
export type Priority = Schemas['Priority'];
export type RuleDryRun = Schemas['RuleDryRun'];
export type Replay = Schemas['Replay'];
export type Run = Schemas['Run'];

export interface SeriesMeta {
  key: Series;
  label: string;
  shortLabel: string;
  unit: string;
  step: number;
  placeholder: number;
  format: (v: number) => string;
}

export const SERIES_META: Record<Series, SeriesMeta> = {
  batt_v: {
    key: 'batt_v',
    label: 'Tensione batteria',
    shortLabel: 'Batteria',
    unit: 'V',
    step: 0.05,
    placeholder: 12.0,
    format: (v) => fmtV(v, 2),
  },
  pv_v: {
    key: 'pv_v',
    label: 'Tensione pannello PV',
    shortLabel: 'Pannello PV',
    unit: 'V',
    step: 0.5,
    placeholder: 18.0,
    format: (v) => fmtV(v, 1),
  },
  charge_a: {
    key: 'charge_a',
    label: 'Corrente di carica',
    shortLabel: 'Corrente',
    unit: 'A',
    step: 0.5,
    placeholder: 5.0,
    format: (v) => fmtA(v, 2),
  },
  temp_batt_c: {
    key: 'temp_batt_c',
    label: 'Temperatura batteria',
    shortLabel: 'Temp. batt.',
    unit: '°C',
    step: 0.5,
    placeholder: 5.0,
    format: (v) => fmtTemp(v),
  },
};

export const SERIES_LIST: SeriesMeta[] = [
  SERIES_META.batt_v,
  SERIES_META.pv_v,
  SERIES_META.charge_a,
  SERIES_META.temp_batt_c,
];

export const OPS_META: Array<{ op: Op; label: string; symbol: string }> = [
  { op: '<', label: 'Minore di (<)', symbol: '<' },
  { op: '<=', label: 'Minore o uguale (≤)', symbol: '≤' },
  { op: '>', label: 'Maggiore di (>)', symbol: '>' },
  { op: '>=', label: 'Maggiore o uguale (≥)', symbol: '≥' },
];

export const PHASES_LIST: Phase[] = ['night', 'bulk', 'absorb', 'float', 'blocked'];

export const STATUS_BYTE_META: Record<StatusByte, { label: string; shortLabel: string }> = {
  alarms: { label: 'Allarmi B3 (alarms)', shortLabel: 'Allarmi' },
  charge: { label: 'Stato carica B3 (charge)', shortLabel: 'Carica' },
  outputs: { label: 'Uscite e protezioni B3 (outputs)', shortLabel: 'Uscite' },
};

export const BIT_DESCRIPTIONS: Record<StatusByte, Array<{ bit: number; label: string }>> = {
  alarms: [
    { bit: 0, label: 'Bit 0 · Riconoscimento batteria anomalo' },
    { bit: 1, label: 'Bit 1 · Batteria scarica (stacco uscita)' },
    { bit: 2, label: 'Bit 2 · Ventola guasta' },
    { bit: 3, label: 'Bit 3 · Sovratemperatura regolatore' },
    { bit: 4, label: 'Bit 4 · Corto o sovracorrente uscita DC' },
    { bit: 5, label: 'Bit 5 · Guasto sensore interno A' },
    { bit: 6, label: 'Bit 6 · Guasto sensore interno B' },
    { bit: 7, label: 'Bit 7 · Guasto sensore temperatura esterno' },
  ],
  charge: [
    { bit: 0, label: 'Bit 0 · In carica' },
    { bit: 1, label: 'Bit 1 · Equalizzazione' },
    { bit: 2, label: 'Bit 2 · Inseguimento MPPT' },
    { bit: 3, label: 'Bit 3 · Mantenimento (Float)' },
    { bit: 4, label: 'Bit 4 · Limite di corrente attivo' },
    { bit: 5, label: 'Bit 5 · Riduzione per temperatura' },
    { bit: 6, label: 'Bit 6 · Carica bloccata da remoto' },
    { bit: 7, label: 'Bit 7 · Sovratensione pannello' },
  ],
  outputs: [
    { bit: 0, label: 'Bit 0 · Relè di carica attivo' },
    { bit: 1, label: 'Bit 1 · Uscita DC (LOAD) accesa' },
    { bit: 2, label: 'Bit 2 · Ventola attiva' },
    { bit: 3, label: 'Bit 3 · Riservato' },
    { bit: 4, label: 'Bit 4 · Protezione sovraccarico uscita' },
    { bit: 5, label: 'Bit 5 · Protezione sovratensione batteria' },
    { bit: 6, label: 'Bit 6 · Riservato' },
    { bit: 7, label: 'Bit 7 · Riservato' },
  ],
};

export const PRIORITY_META: Record<Priority, { label: string; colorVar: string }> = {
  low: { label: 'Bassa', colorVar: 'var(--ink-secondary)' },
  default: { label: 'Normale', colorVar: 'var(--energy-absorb)' },
  high: { label: 'Alta', colorVar: 'var(--risk-caution)' },
  urgent: { label: 'Urgente', colorVar: 'var(--risk-danger)' },
};

export const TRIGGER_TYPES: Array<{
  type: Trigger['type'];
  label: string;
  mode: 'LIVELLO' | 'IMPULSO';
  hint: string;
}> = [
  { type: 'threshold', label: 'Soglia serie', mode: 'LIVELLO', hint: 'Valore su serie SI con isteresi e permanenza' },
  { type: 'bit', label: 'Bit di stato', mode: 'LIVELLO', hint: 'Bit 0–7 di un byte di telemetria B3' },
  { type: 'phase', label: 'Cambio fase', mode: 'IMPULSO', hint: 'Transizione fra fasi di carica (notte, bulk, float…)' },
  { type: 'no_data', label: 'Assenza dati', mode: 'LIVELLO', hint: 'Nessun campione ricevuto per un intervallo' },
  { type: 'cron', label: 'Orario Cron', mode: 'IMPULSO', hint: 'Pianificazione a 5 campi nel fuso del server' },
  { type: 'event', label: 'Evento sistema', mode: 'IMPULSO', hint: 'link.*, settings.external, action.*' },
];

export const CRON_PRESETS: Array<{ label: string; cron: string }> = [
  { label: 'Ogni ora (:00)', cron: '0 * * * *' },
  { label: 'Ogni 15 min', cron: '*/15 * * * *' },
  { label: 'Ogni giorno 08:00', cron: '0 8 * * *' },
  { label: 'Ogni giorno 22:00', cron: '0 22 * * *' },
  { label: 'Mezzanotte', cron: '0 0 * * *' },
];

export const EVENT_PRESETS: Array<{ name: string; label: string }> = [
  { name: 'link.disconnected', label: 'link.disconnected · Elfin disconnesso' },
  { name: 'link.connected', label: 'link.connected · Elfin riconnesso' },
  { name: 'link.intruder', label: 'link.intruder · Tentativo non autorizzato' },
  { name: 'link.rejected', label: 'link.rejected · Connessione rifiutata' },
  { name: 'link.*', label: 'link.* · Tutti gli eventi di collegamento' },
  { name: 'settings.external', label: 'settings.external · Cambio dal tastierino' },
  { name: 'action.failed', label: 'action.failed · Azione fallita' },
  { name: 'action.unverified', label: 'action.unverified · Scrittura non verificata' },
  { name: 'action.*', label: 'action.* · Tutti gli esiti azione' },
];

export const DEFAULT_RULE_IDS = new Set([
  'batteria-bassa',
  'batteria-critica',
  'collegamento-perso',
  'regolatore-muto',
  'impostazioni-tastierino',
  'allarme-bit0',
  'allarme-bit1',
  'allarme-bit2',
  'allarme-bit3',
  'allarme-bit4',
  'allarme-bit5',
  'allarme-bit6',
  'allarme-bit7',
]);

export interface FallbackCommandInfo {
  key: string;
  label: string;
  timedOnly: boolean;
  risk: string;
}

export const FALLBACK_COMMANDS: FallbackCommandInfo[] = [
  { key: 'allow_charge', label: 'Consenti la carica', timedOnly: false, risk: 'safe' },
  { key: 'block_charge', label: 'Blocca la carica (a tempo)', timedOnly: true, risk: 'danger' },
  { key: 'silence_buzzer', label: 'Silenzia il cicalino', timedOnly: false, risk: 'safe' },
  { key: 'backlight', label: 'Retroilluminazione display', timedOnly: false, risk: 'safe' },
  { key: 'load_on', label: 'Accendi uscita DC (LOAD)', timedOnly: false, risk: 'critical' },
  { key: 'load_off', label: 'Spegni uscita DC (a tempo)', timedOnly: true, risk: 'critical' },
];

export interface FallbackParamInfo {
  key: string;
  label: string;
  kind: ParamKind;
  unit: string;
}

export const FALLBACK_PARAMS: FallbackParamInfo[] = [
  { key: 'charge_voltage', label: 'Tensione di carica', kind: 'cv', unit: 'V' },
  { key: 'float_voltage', label: 'Tensione di mantenimento', kind: 'cv', unit: 'V' },
  { key: 'cutoff_voltage', label: 'Stacco per batteria scarica', kind: 'cv', unit: 'V' },
  { key: 'reconnect_voltage', label: 'Riaggancio dopo lo stacco', kind: 'cv', unit: 'V' },
  { key: 'max_charge_current', label: 'Corrente massima di carica', kind: 'ca', unit: 'A' },
  { key: 'overvoltage', label: 'Protezione da sovratensione', kind: 'cv', unit: 'V' },
  { key: 'overvoltage_recover', label: 'Rientro da sovratensione', kind: 'cv', unit: 'V' },
  { key: 'dusk_on_voltage', label: 'Crepuscolare: accensione', kind: 'int', unit: 'V' },
  { key: 'dusk_off_voltage', label: 'Crepuscolare: spegnimento', kind: 'int', unit: 'V' },
  { key: 'delay_on', label: 'Ritardo di accensione', kind: 'int', unit: 's' },
  { key: 'delay_off', label: 'Ritardo di spegnimento', kind: 'int', unit: 's' },
  { key: 'slot1_on', label: 'Fascia 1: accensione', kind: 'hhmm', unit: '' },
  { key: 'slot1_off', label: 'Fascia 1: spegnimento', kind: 'hhmm', unit: '' },
  { key: 'slot2_on', label: 'Fascia 2: accensione', kind: 'hhmm', unit: '' },
  { key: 'slot2_off', label: 'Fascia 2: spegnimento', kind: 'hhmm', unit: '' },
  { key: 'battery_type', label: 'Tipo di batteria', kind: 'enum', unit: '' },
  { key: 'output_mode', label: 'Modalità uscita DC', kind: 'enum', unit: '' },
  { key: 'schedule_flags', label: 'Fasce orarie attive', kind: 'flags', unit: '' },
];

export const PAUSE_PRESETS: Array<{ id: string; label: string; sub?: string; duration_s: number }> = [
  { id: '15m', label: '15 min', duration_s: 900 },
  { id: '1h', label: '1 ora', duration_s: 3600 },
  { id: '6h', label: '6 ore', duration_s: 21600 },
  { id: '24h', label: '24 ore', duration_s: 86400 },
  { id: 'indef', label: 'Indefinita', sub: 'max 7g', duration_s: 604800 },
];

export function formatOpSymbol(op: Op): string {
  switch (op) {
    case '<':
      return '<';
    case '<=':
      return '≤';
    case '>':
      return '>';
    case '>=':
      return '≥';
  }
}

export function getCommandLabel(key: string, schema?: DeviceSchemaResponse | null): {
  label: string;
  timedOnly: boolean;
  risk: string;
  cmd?: DeviceCommandSchema;
} {
  const fromSchema = schema?.commands.find((c) => c.key === key);
  if (fromSchema) {
    return {
      label: fromSchema.label.it || key,
      timedOnly: fromSchema.timed_only,
      risk: fromSchema.class,
      cmd: fromSchema,
    };
  }
  const fb = FALLBACK_COMMANDS.find((c) => c.key === key);
  if (fb) {
    return { label: fb.label, timedOnly: fb.timedOnly, risk: fb.risk };
  }
  return { label: key, timedOnly: false, risk: 'caution' };
}

export function getParamMeta(key: string, schema?: DeviceSchemaResponse | null): {
  label: string;
  kind?: ParamKind;
  unit?: string;
  param?: DeviceParamSchema;
} {
  const fromSchema = schema?.params.find((p) => p.key === key);
  if (fromSchema) {
    return {
      label: fromSchema.label.it || key,
      kind: fromSchema.kind,
      unit: fromSchema.unit,
      param: fromSchema,
    };
  }
  const fb = FALLBACK_PARAMS.find((p) => p.key === key);
  if (fb) {
    return { label: fb.label, kind: fb.kind, unit: fb.unit };
  }
  return { label: key };
}

export function formatWriteValue(key: string, value: number, schema?: DeviceSchemaResponse | null): string {
  const meta = getParamMeta(key, schema);
  if (!meta.kind) return String(value);
  return fmtParamValue(value, meta.kind, meta.unit, meta.param?.values);
}

export function readSampleSeries(sample: Schemas['Sample'], series: Series): number {
  switch (series) {
    case 'batt_v':
      return sample.batt_v;
    case 'pv_v':
      return sample.pv_v;
    case 'charge_a':
      return sample.charge_a;
    case 'temp_batt_c':
      return sample.temp_batt_c;
  }
}

export function readSampleBit(sample: Schemas['Sample'], byte: StatusByte, bit: number): boolean {
  const raw = byte === 'alarms' ? sample.alarms : byte === 'charge' ? sample.charge_bits : sample.output_bits;
  return hasBit(raw, bit);
}

export function formatBitName(byte: StatusByte, bit: number): string {
  const found = BIT_DESCRIPTIONS[byte]?.find((b) => b.bit === bit);
  return found ? found.label : `Bit ${bit}`;
}

export function summarizeTrigger(trigger: Trigger): string {
  switch (trigger.type) {
    case 'threshold': {
      const s = SERIES_META[trigger.series];
      const val = s ? s.format(trigger.value) : String(trigger.value);
      const parts = [`${s?.shortLabel ?? trigger.series} ${formatOpSymbol(trigger.op)} ${val}`];
      if (trigger.for_s && trigger.for_s > 0) parts.push(`per ${fmtDuration(trigger.for_s)}`);
      if (trigger.reset != null) {
        parts.push(`rientro ${s ? s.format(trigger.reset) : trigger.reset}`);
      }
      return parts.join(' · ');
    }
    case 'bit': {
      const byteName = STATUS_BYTE_META[trigger.byte]?.shortLabel ?? trigger.byte;
      const expected = trigger.set === false ? '0 (spento)' : '1 (attivo)';
      const dur = trigger.for_s && trigger.for_s > 0 ? ` · per ${fmtDuration(trigger.for_s)}` : '';
      return `${byteName} bit ${trigger.bit} = ${expected}${dur}`;
    }
    case 'phase': {
      const fromTxt = trigger.from ? phaseLabel(trigger.from) : 'qualsiasi';
      const toTxt = trigger.to ? phaseLabel(trigger.to) : 'qualsiasi';
      return `Fase: ${fromTxt} → ${toTxt}`;
    }
    case 'no_data':
      return `Nessuna lettura per ${fmtDuration(trigger.for_s)}`;
    case 'cron':
      return `Cron ${trigger.cron}`;
    case 'event':
      return `Evento ${trigger.name}`;
  }
}

export function summarizeCondition(cond: Condition): string {
  switch (cond.type) {
    case 'series': {
      const s = SERIES_META[cond.series];
      return `${s?.shortLabel ?? cond.series} ${formatOpSymbol(cond.op)} ${s ? s.format(cond.value) : cond.value}`;
    }
    case 'phase':
      return `Fase ∈ [${cond.phases.map((p) => phaseLabel(p)).join(', ') || 'nessuna'}]`;
    case 'bit': {
      const byteName = STATUS_BYTE_META[cond.byte]?.shortLabel ?? cond.byte;
      return `${byteName} bit ${cond.bit} = ${cond.set === false ? '0' : '1'}`;
    }
    case 'hours': {
      const f = `${String(cond.from).padStart(2, '0')}:00`;
      const t = `${String(cond.to).padStart(2, '0')}:00`;
      return cond.from > cond.to ? `Fascia notturna ${f} → ${t}` : `Fascia oraria ${f} → ${t}`;
    }
  }
}

export function summarizeAction(action: RuleAction, schema?: DeviceSchemaResponse | null): string {
  switch (action.type) {
    case 'notify': {
      const prio = PRIORITY_META[action.priority ?? 'default']?.label ?? 'Normale';
      return `Notifica (${prio}): ${action.title || 'Senza titolo'}`;
    }
    case 'command': {
      const info = getCommandLabel(action.key, schema);
      const dur = action.duration_s ? ` (${fmtDuration(action.duration_s)})` : '';
      return `Comando: ${info.label}${dur}`;
    }
    case 'write': {
      const meta = getParamMeta(action.key, schema);
      const val = formatWriteValue(action.key, action.value, schema);
      return `Imposta ${meta.label} → ${val}`;
    }
    case 'macro':
      return `Macro: ${action.name}`;
    case 'pause':
      return `Pausa automazioni ${fmtDuration(action.duration_s)}`;
  }
}

export function summarizeRuleOneLine(rule: Rule, schema?: DeviceSchemaResponse | null): string {
  const trg = summarizeTrigger(rule.trigger);
  const cnd = rule.conditions?.length ? ` [${rule.conditions.length} cond.]` : '';
  const act =
    rule.actions.length === 1
      ? summarizeAction(rule.actions[0]!, schema)
      : `${rule.actions.length} azioni`;
  return `${trg}${cnd} → ${act}`;
}

export function isRuleNotifyOnly(rule: Rule | null | undefined): boolean {
  if (!rule) return false;
  const p = rule.permissions;
  const noPerms = !p?.may_command && !p?.may_write && !p?.may_touch_load;
  return noPerms && rule.actions.every((a) => a.type === 'notify');
}

export function detectPermissionMismatches(rule: Rule): string[] {
  const warnings: string[] = [];
  const p = rule.permissions ?? {};
  const hasCmd = rule.actions.some((a) => a.type === 'command');
  const hasWrite = rule.actions.some((a) => a.type === 'write');
  const hasMacro = rule.actions.some((a) => a.type === 'macro');
  const touchesLoad = rule.actions.some(
    (a) =>
      (a.type === 'command' && (a.key === 'load_off' || a.key === 'load_on')) ||
      (a.type === 'write' &&
        (a.key === 'output_mode' || a.key === 'cutoff_voltage' || a.key === 'reconnect_voltage')),
  );

  if (hasCmd && !p.may_command) {
    warnings.push('Contiene un comando, ma `may_command` è spento: il server rifiuterà l’esecuzione.');
  }
  if (hasWrite && !p.may_write) {
    warnings.push('Contiene una scrittura parametro, ma `may_write` è spento: il server rifiuterà l’esecuzione.');
  }
  if (hasMacro && !p.may_command && !p.may_write) {
    warnings.push('Avvia una macro senza `may_command`/`may_write`: funzionerà solo se la macro invia solo notifiche.');
  }
  if (touchesLoad && !p.may_touch_load) {
    warnings.push('L’azione tocca l’uscita LOAD o le soglie di stacco e richiede `may_touch_load` (sotto interblocco di sito).');
  }
  return warnings;
}

export function extractDecision(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.decision === 'string') return obj.decision;
    if (typeof obj.state === 'string') return obj.state;
  }
  return 'nothing';
}

export function extractHitTs(hit: Record<string, unknown>): number | null {
  return typeof hit.ts === 'number' ? hit.ts : null;
}

export function extractActionIds(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is number => typeof v === 'number');
  }
  if (raw && typeof raw === 'object') {
    const vals = Object.values(raw as Record<string, unknown>);
    return vals.filter((v): v is number => typeof v === 'number');
  }
  return [];
}

export function decisionMeta(decision: string): {
  label: string;
  colorVar: string;
  desc: string;
} {
  switch (decision) {
    case 'fire':
      return {
        label: 'SCATTA (fire)',
        colorVar: 'var(--energy-float)',
        desc: 'Trigger e condizioni soddisfatti: eseguirebbe le azioni.',
      };
    case 'resolve':
      return {
        label: 'RIENTRA (resolve)',
        colorVar: 'var(--energy-absorb)',
        desc: 'Trigger di livello rientrato sotto la banda d’isteresi.',
      };
    case 'held':
      return {
        label: 'TRATTENUTA (held)',
        colorVar: 'var(--risk-caution)',
        desc: 'Scatterebbe ma è trattenuta dal cooldown.',
      };
    default:
      return {
        label: 'QUIETE (nothing)',
        colorVar: 'var(--ink-secondary)',
        desc: 'Condizione di innesco non attiva allo stato attuale.',
      };
  }
}

export function slugifyRuleId(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function validateCronClient(expr: string): string | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return 'Cron: servono 5 campi (minuto ora giorno mese giorno-settimana).';
  }
  const ranges: Array<[number, number, string]> = [
    [0, 59, 'minuto'],
    [0, 23, 'ora'],
    [1, 31, 'giorno'],
    [1, 12, 'mese'],
    [0, 7, 'giorno-settimana'],
  ];
  for (let i = 0; i < 5; i++) {
    const raw = fields[i]!;
    const [lo, hi, label] = ranges[i]!;
    for (const part of raw.split(',')) {
      if (!part) return `Cron (${label}): elemento vuoto.`;
      const slashParts = part.split('/');
      if (slashParts.length > 2) return `Cron (${label}): sintassi "${part}" non valida.`;
      if (slashParts.length === 2) {
        const step = Number(slashParts[1]);
        if (!Number.isInteger(step) || step <= 0) {
          return `Cron (${label}): passo "${slashParts[1]}" non valido.`;
        }
      }
      const rangeStr = slashParts[0]!;
      if (rangeStr === '*') continue;
      if (rangeStr.includes('-')) {
        const bounds = rangeStr.split('-');
        if (bounds.length !== 2) return `Cron (${label}): intervallo "${rangeStr}" non valido.`;
        const a = Number(bounds[0]);
        const b = Number(bounds[1]);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < lo || b > hi || a > b) {
          return `Cron (${label}): "${part}" fuori intervallo ${lo}-${hi}.`;
        }
      } else {
        const v = Number(rangeStr);
        if (!Number.isInteger(v) || v < lo || v > hi) {
          return `Cron (${label}): valore "${rangeStr}" fuori intervallo ${lo}-${hi}.`;
        }
      }
    }
  }
  return null;
}

const VALID_EVENT_PREFIXES = ['link.', 'settings.external', 'action.'];

export function validateRuleDraft(rule: Rule): string[] {
  const errors: string[] = [];
  if (!rule.id || rule.id.length > 64 || !/^[a-z0-9_-]+$/.test(rule.id)) {
    errors.push('ID regola: 1–64 caratteri fra a-z, 0-9, `_`, `-`.');
  }
  if ((rule.cooldown_s ?? 0) < 0) {
    errors.push('Cooldown: deve essere ≥ 0 secondi.');
  }

  const trg = rule.trigger;
  switch (trg.type) {
    case 'threshold': {
      if (!Number.isFinite(trg.value)) {
        errors.push('Trigger soglia: valore non valido.');
      }
      if (trg.reset != null) {
        if (!Number.isFinite(trg.reset)) {
          errors.push('Trigger soglia: valore di rientro non valido.');
        } else {
          const isBelow = trg.op === '<' || trg.op === '<=';
          if ((isBelow && trg.reset < trg.value) || (!isBelow && trg.reset > trg.value)) {
            errors.push(
              `Isteresi non coerente: con "${formatOpSymbol(trg.op)} ${trg.value}" il rientro (${trg.reset}) deve stare dalla parte opposta della soglia.`,
            );
          }
        }
      }
      if ((trg.for_s ?? 0) < 0) {
        errors.push('Trigger soglia: la permanenza (for_s) non può essere negativa.');
      }
      break;
    }
    case 'bit': {
      if (trg.bit < 0 || trg.bit > 7) {
        errors.push('Trigger bit: il bit deve essere fra 0 e 7.');
      }
      if ((trg.for_s ?? 0) < 0) {
        errors.push('Trigger bit: la permanenza non può essere negativa.');
      }
      break;
    }
    case 'no_data': {
      if (!Number.isFinite(trg.for_s) || trg.for_s <= 0) {
        errors.push('Trigger assenza dati: for_s deve essere > 0 secondi.');
      }
      break;
    }
    case 'cron': {
      const cronErr = validateCronClient(trg.cron);
      if (cronErr) errors.push(cronErr);
      break;
    }
    case 'event': {
      const name = trg.name.trim();
      if (!VALID_EVENT_PREFIXES.some((p) => name.startsWith(p))) {
        errors.push('Trigger evento: nome atteso con prefisso `link.`, `settings.external` o `action.`.');
      }
      break;
    }
    case 'phase':
      break;
  }

  for (let i = 0; i < (rule.conditions?.length ?? 0); i++) {
    const c = rule.conditions![i]!;
    if (c.type === 'series' && !Number.isFinite(c.value)) {
      errors.push(`Condizione #${i + 1}: valore serie non valido.`);
    } else if (c.type === 'bit' && (c.bit < 0 || c.bit > 7)) {
      errors.push(`Condizione #${i + 1}: bit deve essere 0–7.`);
    } else if (c.type === 'hours' && (c.from < 0 || c.from > 23 || c.to < 0 || c.to > 24)) {
      errors.push(`Condizione #${i + 1}: ore valide 0–23 (inizio) e 0–24 (fine).`);
    } else if (c.type === 'phase' && c.phases.length === 0) {
      errors.push(`Condizione #${i + 1}: seleziona almeno una fase.`);
    }
  }

  if (!rule.actions || rule.actions.length === 0) {
    errors.push('Serve almeno un’azione.');
  } else {
    for (let i = 0; i < rule.actions.length; i++) {
      const a = rule.actions[i]!;
      if (a.type === 'notify' && !a.title.trim()) {
        errors.push(`Azione #${i + 1} (Notifica): inserisci un titolo.`);
      } else if (a.type === 'command') {
        if (!a.key.trim()) errors.push(`Azione #${i + 1} (Comando): seleziona un comando.`);
        if ((a.key === 'block_charge' || a.key === 'load_off') && (!a.duration_s || a.duration_s <= 0)) {
          errors.push(`Azione #${i + 1}: il comando \`${a.key}\` richiede una durata > 0 s.`);
        }
      } else if (a.type === 'write' && (!a.key.trim() || !Number.isFinite(a.value))) {
        errors.push(`Azione #${i + 1} (Scrittura): chiave e valore numerico obbligatori.`);
      } else if (a.type === 'macro' && !/^[a-z0-9_-]{1,64}$/.test(a.name.trim())) {
        errors.push(`Azione #${i + 1} (Macro): id macro non valido (a-z, 0-9, _, -).`);
      } else if (a.type === 'pause' && (!Number.isFinite(a.duration_s) || a.duration_s <= 0)) {
        errors.push(`Azione #${i + 1} (Pausa): durata deve essere > 0 secondi.`);
      }
    }
  }

  return errors;
}

export function createDefaultRuleDraft(): Rule {
  return {
    id: '',
    name: '',
    trigger: {
      type: 'threshold',
      series: 'batt_v',
      op: '<',
      value: 12.1,
      reset: 12.5,
      for_s: 300,
    },
    conditions: [],
    actions: [
      {
        type: 'notify',
        priority: 'high',
        title: 'Tensione batteria bassa',
        body: '',
      },
    ],
    cooldown_s: 1800,
    permissions: {
      may_command: false,
      may_write: false,
      may_touch_load: false,
    },
  };
}

export function formatPhaseChip(phase: Phase): { label: string; color: string } {
  return {
    label: phaseLabel(phase),
    color: phaseColorVar(phase),
  };
}

/**
 * Calcola il tempo residuo della pausa globale tenendo conto sia dell'orologio reale
 * che dell'orologio accelerato x600 in modalità demo (dove `sample.ts` e `paused_until`
 * possono essere avanti di settimane rispetto al clock locale del browser).
 */
export function computePauseRemaining(params: {
  pausedUntil: number | null | undefined;
  nowLocalSec: number;
  sampleTs: number | null | undefined;
}): {
  remainingS: number | null;
  isSimulatedClock: boolean;
} {
  const { pausedUntil, nowLocalSec, sampleTs } = params;
  if (!pausedUntil) return { remainingS: null, isSimulatedClock: false };

  const diffLocal = pausedUntil - nowLocalSec;
  // Il backend accetta al massimo 7 giorni (604800 s): se la differenza locale supera 8 giorni,
  // stiamo osservando un orologio server simulato/spostato (es. demo x600).
  if (diffLocal > 8 * 86400 && typeof sampleTs === 'number') {
    return {
      remainingS: Math.max(0, pausedUntil - sampleTs),
      isSimulatedClock: true,
    };
  }
  return {
    remainingS: Math.max(0, diffLocal),
    isSimulatedClock: false,
  };
}
