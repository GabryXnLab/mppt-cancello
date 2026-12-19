import type { ParamKind } from '@/core/api/types';
import { fmtDuration, fmtParamValue } from '@/core/format';

export interface ParamSpec {
  key: string;
  code: number;
  width: 1 | 2 | 4;
  kind: ParamKind;
  unit: string;
  labelIt: string;
  options?: Array<{ value: number; label: { it: string; en: string } }>;
}

const BATTERY_TYPES = [
  { value: 0, label: { it: 'Senza manutenzione (AGM)', en: 'AGM' } },
  { value: 1, label: { it: 'Gel', en: 'Gel' } },
  { value: 2, label: { it: 'Acido libero', en: 'Flooded' } },
  { value: 3, label: { it: 'Litio', en: 'Lithium' } },
];

const OUTPUT_MODES = [
  { value: 0, label: { it: 'Spenta', en: 'Off' } },
  { value: 1, label: { it: 'Automatica', en: 'Automatic' } },
  { value: 2, label: { it: 'A orario', en: 'Timed' } },
  { value: 3, label: { it: 'Crepuscolare', en: 'Dusk to dawn' } },
  { value: 4, label: { it: 'Controllo remoto', en: 'Remote control' } },
];

const SCHEDULE_FLAGS = [
  { value: 1, label: { it: 'Fascia 1', en: 'Slot 1' } },
  { value: 2, label: { it: 'Fascia 2', en: 'Slot 2' } },
];

const NOMINAL_VOLTAGES = [
  { value: 0, label: { it: 'Automatica', en: 'Auto' } },
  { value: 1, label: { it: '12 V', en: '12 V' } },
  { value: 2, label: { it: '24 V', en: '24 V' } },
  { value: 4, label: { it: '48 V', en: '48 V' } },
];

export const PARAM_SPECS: ParamSpec[] = [
  { key: 'battery_type', code: 0x09, width: 1, kind: 'enum', unit: '', labelIt: 'Tipo di batteria', options: BATTERY_TYPES },
  { key: 'nominal_voltage', code: 0x0a, width: 1, kind: 'enum', unit: '', labelIt: 'Tensione nominale (vietato)', options: NOMINAL_VOLTAGES },
  { key: 'output_mode', code: 0x0c, width: 1, kind: 'enum', unit: '', labelIt: 'Modalità uscita DC', options: OUTPUT_MODES },
  { key: 'model_code', code: 0x11, width: 1, kind: 'int', unit: '', labelIt: 'Codice modello (vietato)' },
  { key: 'schedule_flags', code: 0x12, width: 1, kind: 'flags', unit: '', labelIt: 'Fasce orarie attive', options: SCHEDULE_FLAGS },
  { key: 'charge_voltage', code: 0x21, width: 2, kind: 'cv', unit: 'V', labelIt: 'Tensione di carica' },
  { key: 'float_voltage', code: 0x22, width: 2, kind: 'cv', unit: 'V', labelIt: 'Tensione di mantenimento' },
  { key: 'cutoff_voltage', code: 0x23, width: 2, kind: 'cv', unit: 'V', labelIt: 'Stacco batteria scarica' },
  { key: 'max_charge_current', code: 0x25, width: 2, kind: 'ca', unit: 'A', labelIt: 'Corrente massima carica' },
  { key: 'reconnect_voltage', code: 0x26, width: 2, kind: 'cv', unit: 'V', labelIt: 'Riaggancio dopo stacco' },
  { key: 'overvoltage', code: 0x27, width: 2, kind: 'cv', unit: 'V', labelIt: 'Protezione sovratensione' },
  { key: 'overvoltage_recover', code: 0x28, width: 2, kind: 'cv', unit: 'V', labelIt: 'Rientro sovratensione' },
  { key: 'dusk_on_voltage', code: 0x29, width: 2, kind: 'int', unit: 'V', labelIt: 'Crepuscolare: accensione' },
  { key: 'dusk_off_voltage', code: 0x2a, width: 2, kind: 'int', unit: 'V', labelIt: 'Crepuscolare: spegnimento' },
  { key: 'delay_on', code: 0x2b, width: 2, kind: 'int', unit: 's', labelIt: 'Ritardo di accensione' },
  { key: 'delay_off', code: 0x2c, width: 2, kind: 'int', unit: 's', labelIt: 'Ritardo di spegnimento' },
  { key: 'slot1_on', code: 0x2d, width: 4, kind: 'hhmm', unit: '', labelIt: 'Fascia 1: accensione' },
  { key: 'slot1_off', code: 0x2e, width: 4, kind: 'hhmm', unit: '', labelIt: 'Fascia 1: spegnimento' },
  { key: 'slot2_on', code: 0x2f, width: 4, kind: 'hhmm', unit: '', labelIt: 'Fascia 2: accensione' },
  { key: 'slot2_off', code: 0x30, width: 4, kind: 'hhmm', unit: '', labelIt: 'Fascia 2: spegnimento' },
];

export const PARAM_BY_KEY = new Map<string, ParamSpec>(PARAM_SPECS.map((p) => [p.key, p]));
export const PARAM_BY_CODE = new Map<number, ParamSpec>(PARAM_SPECS.map((p) => [p.code, p]));

export interface CommandSpec {
  key: string;
  actionCode: number;
  labelIt: string;
}

export const COMMAND_SPECS: CommandSpec[] = [
  { key: 'allow_charge', actionCode: 0x01, labelIt: 'Consenti la carica' },
  { key: 'block_charge', actionCode: 0x02, labelIt: 'Blocca la carica' },
  { key: 'load_on', actionCode: 0x03, labelIt: 'Accendi uscita DC' },
  { key: 'load_off', actionCode: 0x04, labelIt: 'Spegni uscita DC' },
  { key: 'silence_buzzer', actionCode: 0x05, labelIt: 'Silenzia il cicalino' },
  { key: 'backlight', actionCode: 0x06, labelIt: 'Retroilluminazione display' },
];

export const COMMAND_BY_KEY = new Map<string, CommandSpec>(COMMAND_SPECS.map((c) => [c.key, c]));
export const COMMAND_BY_CODE = new Map<number, CommandSpec>(
  COMMAND_SPECS.map((c) => [c.actionCode, c]),
);

const READ_COMMANDS: Record<number, { name: string; expectedRespLen: number; desc: string }> = {
  0xb1: { name: 'B1', expectedRespLen: 93, desc: 'Dump completo stato + B2' },
  0xb2: { name: 'B2', expectedRespLen: 64, desc: 'Lettura impostazioni' },
  0xb3: { name: 'B3', expectedRespLen: 37, desc: 'Lettura tempo reale' },
  0xa1: { name: 'A1', expectedRespLen: 45, desc: 'Dump ridotto serie A' },
  0xa2: { name: 'A2', expectedRespLen: 26, desc: 'Impostazioni serie A' },
  0xa3: { name: 'A3', expectedRespLen: 21, desc: 'Tempo reale serie A' },
};

const EE_REASONS: Record<number, string> = {
  0x01: 'Stato attuale non consente l’operazione',
  0x02: 'Codice parametro o comando non riconosciuto',
  0x03: 'Valore fuori limite (overflow)',
};

const BAUD_CODES: Record<number, string> = {
  1: '1200 baud',
  2: '2400 baud',
  3: '4800 baud',
  4: '9600 baud',
};

/**
 * Restituisce un'etichetta leggibile in italiano per la chiave dell'azione.
 */
export function resolveActionKeyLabel(key: string | null | undefined, kind: string): string {
  if (!key) {
    if (kind === 'clock') return 'Sincronizza orologio';
    if (kind === 'raw') return 'Frame esadecimale grezzo';
    return 'Azione senza chiave';
  }
  const cmd = COMMAND_BY_KEY.get(key);
  if (cmd) return cmd.labelIt;
  const param = PARAM_BY_KEY.get(key);
  if (param) return param.labelIt;
  if (key === 'clock') return 'Sincronizza orologio regolatore';
  if (key === 'raw') return 'Console frame grezzo';
  return key;
}

/**
 * Formatta un valore prima/dopo/osservato tenendo conto del dizionario AMPINVT.
 */
export function formatActionTargetValue(
  key: string | null | undefined,
  kind: string,
  raw: unknown,
): { primary: string; rawTag?: string } {
  if (raw === null || raw === undefined) {
    return { primary: '—' };
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const param = key ? PARAM_BY_KEY.get(key) : undefined;
    if (param) {
      const formatted = fmtParamValue(raw, param.kind, param.unit, param.options);
      if (formatted !== String(raw)) {
        return { primary: formatted, rawTag: String(raw) };
      }
      return { primary: formatted };
    }
    if (kind === 'command' && key === 'block_charge') {
      return { primary: fmtDuration(raw) };
    }
    return { primary: String(raw) };
  }
  if (typeof raw === 'string') {
    return { primary: raw };
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if ('value' in obj && Object.keys(obj).length === 1) {
      return formatActionTargetValue(key, kind, obj.value);
    }
    return { primary: JSON.stringify(raw) };
  }
  return { primary: String(raw) };
}

export function hexByte(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function hexBytes(bytes: number[]): string {
  return bytes.map(hexByte).join(' ');
}

export function parseHexBytes(raw: string | null | undefined): {
  bytes: number[];
  valid: boolean;
  error?: string;
} {
  if (!raw || !raw.trim()) {
    return { bytes: [], valid: false, error: 'Stringa esadecimale vuota' };
  }
  const cleaned = raw.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
  if (cleaned.length === 0) {
    return { bytes: [], valid: false, error: 'Nessuna cifra esadecimale valida' };
  }
  if (cleaned.length % 2 !== 0) {
    return { bytes: [], valid: false, error: 'Numero dispari di nibble esadecimali' };
  }
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 2) {
    const parsed = Number.parseInt(cleaned.slice(i, i + 2), 16);
    if (Number.isNaN(parsed)) {
      return { bytes: [], valid: false, error: 'Byte esadecimale non valido' };
    }
    bytes.push(parsed);
  }
  return { bytes, valid: true };
}

export function computeChecksum(bytes: number[]): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum = (sum + bytes[i]) & 0xff;
  }
  return sum;
}

export type ChipRole =
  | 'addr'
  | 'cmd'
  | 'code'
  | 'payload'
  | 'checksum_ok'
  | 'checksum_err'
  | 'error';

export interface FrameByteChip {
  id: string;
  offsetLabel: string;
  hex: string;
  role: ChipRole;
  fieldLabel: string;
  meaning: string;
}

export interface DecodedFrame {
  direction: 'tx' | 'rx';
  bytes: number[];
  normalizedHex: string;
  byteCount: number;
  commandByte: number | null;
  commandName: string;
  summary: string;
  checksumOk: boolean;
  actualChecksum: number | null;
  expectedChecksum: number | null;
  isErrorReply: boolean;
  chips: FrameByteChip[];
}

function decodeBcdByte(b: number): string {
  const hi = (b >> 4) & 0x0f;
  const lo = b & 0x0f;
  if (hi <= 9 && lo <= 9) {
    return `${hi}${lo}`;
  }
  return `0x${hexByte(b)}`;
}

function formatWritePayload(param: ParamSpec | undefined, d1: number, d2: number, d3: number, d4: number): string {
  if (!param) {
    const u32 = ((d1 << 24) | (d2 << 16) | (d3 << 8) | d4) >>> 0;
    const u16 = (d3 << 8) | d4;
    return `d1..d4 = ${hexBytes([d1, d2, d3, d4])} (u16=${u16}, u32=${u32})`;
  }
  if (param.width === 1) {
    return fmtParamValue(d4, param.kind, param.unit, param.options);
  }
  if (param.width === 2) {
    const rawVal = (d3 << 8) | d4;
    const fmt = fmtParamValue(rawVal, param.kind, param.unit, param.options);
    return fmt !== String(rawVal) ? `${fmt} (${rawVal})` : fmt;
  }
  // width === 4 (hhmm: una cifra decimale per byte)
  const hhmm = d1 * 1000 + d2 * 100 + d3 * 10 + d4;
  return `${d1}${d2}:${d3}${d4} (raw ${hhmm})`;
}

/**
 * Decodifica byte per byte un frame AMPINVT TX o RX (richiesta 8 B o risposta lunga B1/B2/B3).
 */
export function decodeAmpinvtFrame(
  rawHex: string | null | undefined,
  direction: 'tx' | 'rx',
): DecodedFrame | null {
  if (!rawHex || !rawHex.trim()) return null;
  const parsed = parseHexBytes(rawHex);
  if (!parsed.valid || parsed.bytes.length === 0) {
    return {
      direction,
      bytes: [],
      normalizedHex: rawHex.trim(),
      byteCount: 0,
      commandByte: null,
      commandName: 'NON VALIDO',
      summary: parsed.error || 'Frame non decodificabile',
      checksumOk: false,
      actualChecksum: null,
      expectedChecksum: null,
      isErrorReply: false,
      chips: [
        {
          id: 'err-parse',
          offsetLabel: 'RAW',
          hex: rawHex.trim(),
          role: 'error',
          fieldLabel: 'Errore esadecimale',
          meaning: parsed.error || 'Formato esadecimale non valido',
        },
      ],
    };
  }

  const bytes = parsed.bytes;
  const normalizedHex = hexBytes(bytes);
  const byteCount = bytes.length;

  if (byteCount < 3) {
    return {
      direction,
      bytes,
      normalizedHex,
      byteCount,
      commandByte: bytes[1] ?? null,
      commandName: 'CORTO',
      summary: `Frame troncato (${byteCount} byte)`,
      checksumOk: false,
      actualChecksum: null,
      expectedChecksum: null,
      isErrorReply: false,
      chips: bytes.map((b, idx) => ({
        id: `b-${idx}`,
        offsetLabel: `B${idx}`,
        hex: hexByte(b),
        role: 'error',
        fieldLabel: `Byte ${idx}`,
        meaning: 'Frame incompleto (< 3 byte)',
      })),
    };
  }

  const expectedChecksum = computeChecksum(bytes.slice(0, byteCount - 1));
  const actualChecksum = bytes[byteCount - 1];
  const checksumOk = expectedChecksum === actualChecksum;

  const addr = bytes[0];
  const cmd = bytes[1];
  const chips: FrameByteChip[] = [];

  chips.push({
    id: 'addr',
    offsetLabel: 'B0',
    hex: hexByte(addr),
    role: 'addr',
    fieldLabel: 'Indirizzo',
    meaning: addr === 0 ? 'Broadcast (0x00)' : addr === 1 ? 'Regolatore #1 (0x01)' : `Nodo 0x${hexByte(addr)}`,
  });

  let commandName = `0x${hexByte(cmd)}`;
  let summary = `Comando 0x${hexByte(cmd)} (${byteCount} B)`;
  let isErrorReply = false;

  if (byteCount === 8) {
    const b2 = bytes[2];
    const b3 = bytes[3];
    const b4 = bytes[4];
    const b5 = bytes[5];
    const b6 = bytes[6];

    if (cmd === 0xc0) {
      commandName = 'Comando C0';
      const cSpec = COMMAND_BY_CODE.get(b2);
      const actionMeaning = cSpec ? `${cSpec.labelIt} (0x${hexByte(b2)})` : `Azione sconosciuta (0x${hexByte(b2)})`;
      summary = `C0 · ${cSpec ? cSpec.labelIt : `azione 0x${hexByte(b2)}`}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: 'Comando C0',
        meaning: 'Controllo immediato',
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'code',
        fieldLabel: 'Azione',
        meaning: actionMeaning,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Payload',
        meaning: b3 === 0 && b4 === 0 && b5 === 0 && b6 === 0 ? 'Riservato (00 00 00 00)' : `Dati extra: ${hexBytes([b3, b4, b5, b6])}`,
      });
    } else if (cmd === 0xd0 || cmd === 0xdb) {
      commandName = cmd === 0xd0 ? 'Scrittura D0' : 'Scrittura DB';
      const pSpec = PARAM_BY_CODE.get(b2);
      const payloadMeaning = formatWritePayload(pSpec, b3, b4, b5, b6);
      summary = `${cmd === 0xd0 ? 'D0' : 'DB'} · ${pSpec ? pSpec.labelIt : `param 0x${hexByte(b2)}`} → ${payloadMeaning}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: commandName,
        meaning: cmd === 0xd0 ? 'Scrittura parametro' : 'Scrittura parametro (variante DB)',
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'code',
        fieldLabel: 'Parametro',
        meaning: pSpec ? `${pSpec.labelIt} (${pSpec.key})` : `Codice sconosciuto 0x${hexByte(b2)}`,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Payload d1..d4',
        meaning: payloadMeaning,
      });
    } else if (cmd === 0xdf) {
      commandName = 'Orologio DF';
      const dateDecoded = `20${decodeBcdByte(b2)}-${decodeBcdByte(b3)}-${decodeBcdByte(b4)} ${decodeBcdByte(b5)}:${decodeBcdByte(b6)}`;
      summary = `DF · Imposta orologio → ${dateDecoded}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: 'Comando DF',
        meaning: 'Imposta orologio interno',
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2..B4',
        hex: hexBytes([b2, b3, b4]),
        role: 'code',
        fieldLabel: 'Data BCD',
        meaning: `20${decodeBcdByte(b2)}-${decodeBcdByte(b3)}-${decodeBcdByte(b4)}`,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B5..B6',
        hex: hexBytes([b5, b6]),
        role: 'payload',
        fieldLabel: 'Ora BCD',
        meaning: `${decodeBcdByte(b5)}:${decodeBcdByte(b6)}`,
      });
    } else if (cmd === 0xee) {
      isErrorReply = true;
      commandName = 'Rifiuto EE';
      const reasonText = EE_REASONS[b2] || `Motivo sconosciuto (0x${hexByte(b2)})`;
      summary = `Rifiuto regolatore (EE ${hexByte(b2)}): ${reasonText}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'error',
        fieldLabel: 'Errore EE',
        meaning: 'Risposta di rifiuto dal regolatore',
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'error',
        fieldLabel: 'Motivo',
        meaning: reasonText,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Cmd/Cod rifiutato',
        meaning: `Comando 0x${hexByte(b3)}, codice 0x${hexByte(b4)}`,
      });
    } else if (cmd === 0xde) {
      commandName = 'Baud DE';
      const baudTxt = BAUD_CODES[b3] || `Codice ${b3}`;
      summary = `DE · Velocità seriale → ${baudTxt}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: 'Comando DE',
        meaning: 'Cambio velocità seriale',
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'code',
        fieldLabel: 'Sottocodice',
        meaning: b2 === 0x42 ? "Marcatore 'B' (0x42)" : `0x${hexByte(b2)}`,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Baud',
        meaning: baudTxt,
      });
    } else if (READ_COMMANDS[cmd]) {
      const rSpec = READ_COMMANDS[cmd];
      commandName = `Lettura ${rSpec.name}`;
      summary = `${rSpec.name} · Richiesta ${rSpec.desc.toLowerCase()}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: commandName,
        meaning: rSpec.desc,
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'code',
        fieldLabel: 'Subcomando',
        meaning: b2 === 1 ? 'Standard (0x01)' : `0x${hexByte(b2)}`,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Payload',
        meaning: b3 === 0 && b4 === 0 && b5 === 0 && b6 === 0 ? 'Padding (00 00 00 00)' : hexBytes([b3, b4, b5, b6]),
      });
    } else {
      commandName = `0x${hexByte(cmd)}`;
      summary = `Frame 8 B · cmd 0x${hexByte(cmd)}, sub 0x${hexByte(b2)}`;
      chips.push({
        id: 'cmd',
        offsetLabel: 'B1',
        hex: hexByte(cmd),
        role: 'cmd',
        fieldLabel: 'Comando',
        meaning: `Codice 0x${hexByte(cmd)}`,
      });
      chips.push({
        id: 'code',
        offsetLabel: 'B2',
        hex: hexByte(b2),
        role: 'code',
        fieldLabel: 'Codice',
        meaning: `Byte 2 = 0x${hexByte(b2)}`,
      });
      chips.push({
        id: 'payload',
        offsetLabel: 'B3..B6',
        hex: hexBytes([b3, b4, b5, b6]),
        role: 'payload',
        fieldLabel: 'Payload d1..d4',
        meaning: hexBytes([b3, b4, b5, b6]),
      });
    }
  } else {
    // Risposta lunga (B1 = 93 B, B2 = 64 B, B3 = 37 B, o altra risposta variabile)
    const rSpec = READ_COMMANDS[cmd];
    const sub = bytes[2];
    const payloadLen = Math.max(0, byteCount - 4);
    commandName = rSpec ? `Risposta ${rSpec.name}` : `Risposta 0x${hexByte(cmd)}`;
    summary = rSpec
      ? `${rSpec.name} · ${rSpec.desc} (${byteCount} B)`
      : `Risposta multi-byte (${byteCount} B)`;

    chips.push({
      id: 'cmd',
      offsetLabel: 'B1',
      hex: hexByte(cmd),
      role: 'cmd',
      fieldLabel: commandName,
      meaning: rSpec ? rSpec.desc : `Comando 0x${hexByte(cmd)}`,
    });
    chips.push({
      id: 'code',
      offsetLabel: 'B2',
      hex: hexByte(sub),
      role: 'code',
      fieldLabel: 'Subcomando',
      meaning: `0x${hexByte(sub)}`,
    });

    if (payloadLen > 0) {
      const payloadBytes = bytes.slice(3, byteCount - 1);
      let payloadPreview = `${payloadLen} byte dati`;
      if (cmd === 0xb3 && byteCount >= 28) {
        const pvV = ((bytes[6] << 8) | bytes[7]) / 10;
        const battV = ((bytes[8] << 8) | bytes[9]) / 100;
        const chgA = ((bytes[10] << 8) | bytes[11]) / 100;
        payloadPreview = `PV ${pvV.toFixed(1)} V · Batt ${battV.toFixed(2)} V · Carica ${chgA.toFixed(2)} A`;
      } else if (cmd === 0xb2 && byteCount >= 27) {
        const chgV = ((bytes[11] << 8) | bytes[12]) / 100;
        const fltV = ((bytes[13] << 8) | bytes[14]) / 100;
        const cutV = ((bytes[15] << 8) | bytes[16]) / 100;
        payloadPreview = `Carica ${chgV.toFixed(2)} V · Float ${fltV.toFixed(2)} V · Stacco ${cutV.toFixed(2)} V`;
      }
      const previewHex =
        payloadBytes.length <= 8
          ? hexBytes(payloadBytes)
          : `${hexBytes(payloadBytes.slice(0, 6))} … ${hexBytes(payloadBytes.slice(-2))}`;
      chips.push({
        id: 'payload',
        offsetLabel: `B3..B${byteCount - 2}`,
        hex: previewHex,
        role: 'payload',
        fieldLabel: `Dati (${payloadLen} B)`,
        meaning: payloadPreview,
      });
    }
  }

  chips.push({
    id: 'chk',
    offsetLabel: `B${byteCount - 1}`,
    hex: hexByte(actualChecksum),
    role: checksumOk ? 'checksum_ok' : 'checksum_err',
    fieldLabel: checksumOk ? 'Checksum OK' : 'Checksum ERR',
    meaning: checksumOk
      ? `Somma B0..B${byteCount - 2} & 0xFF = 0x${hexByte(expectedChecksum)}`
      : `Atteso 0x${hexByte(expectedChecksum)}, ricevuto 0x${hexByte(actualChecksum)}`,
  });

  return {
    direction,
    bytes,
    normalizedHex,
    byteCount,
    commandByte: cmd,
    commandName,
    summary,
    checksumOk,
    actualChecksum,
    expectedChecksum,
    isErrorReply,
    chips,
  };
}

export interface TxRxComparison {
  status: 'echo_ok' | 'reply_ee' | 'reply_diff' | 'no_rx' | 'tx_missing';
  label: string;
  tone: 'ok' | 'warn' | 'err' | 'muted';
}

export function compareTxRx(
  tx: DecodedFrame | null,
  rx: DecodedFrame | null,
): TxRxComparison {
  if (!tx && !rx) {
    return {
      status: 'tx_missing',
      label: 'Nessun frame seriale trasmesso (bloccato prima del bus)',
      tone: 'muted',
    };
  }
  if (!tx && rx) {
    return {
      status: 'reply_diff',
      label: 'Solo risposta RX disponibile',
      tone: 'warn',
    };
  }
  if (tx && !rx) {
    return {
      status: 'no_rx',
      label: 'Nessuna risposta RX dal regolatore',
      tone: 'warn',
    };
  }
  if (rx!.isErrorReply) {
    return {
      status: 'reply_ee',
      label: rx!.summary,
      tone: 'err',
    };
  }
  if (!rx!.checksumOk) {
    return {
      status: 'reply_diff',
      label: 'Risposta RX con checksum non valido',
      tone: 'err',
    };
  }
  if (tx!.normalizedHex === rx!.normalizedHex) {
    return {
      status: 'echo_ok',
      label: 'Eco TX ≡ RX identica (conferma regolatore)',
      tone: 'ok',
    };
  }
  return {
    status: 'reply_diff',
    label: `Risposta RX ricevuta (${rx!.byteCount} B)`,
    tone: 'ok',
  };
}
