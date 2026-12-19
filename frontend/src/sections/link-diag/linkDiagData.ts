import type { DeviceInfo, Schemas } from '@/core/api/types';
import { getMockScenario, type MockScenario } from '@/core/mock/scenarios';

export interface LinkDiagCapabilities {
  deviceInfoSupported: boolean;
  deviceInfoRefreshSupported: boolean;
  identityConfirmSupported: boolean;
  probed: boolean;
}

export interface NormalizedLinkData {
  status: 'online' | 'silent' | 'offline' | string;
  identityOk: boolean;
  txBytes: number;
  rxBytes: number;
  totalBytes: number;
  txPct: number;
  rxPct: number;
  intruders: number;
  rejected: number;
  framesOk: number;
  framesTimeout: number;
  framesChecksum: number;
  framesResync: number;
  framesTotal: number;
  okRatePct: number | null;
}

export interface RawValidationResult {
  valid: boolean;
  complete: boolean;
  bytes: number[];
  spacedHex: string;
  computedChecksum: number | null;
  checksumMatch: boolean;
  serverWillReject: boolean;
  errors: string[];
  warnings: string[];
  summary: string;
}

export interface RawPreset {
  id: string;
  label: string;
  detail: string;
  hex: string;
}

export const RAW_PRESETS: RawPreset[] = [
  {
    id: 'read-b3',
    label: 'Lettura B3 (Live)',
    detail: 'Telemetria in tempo reale · 37 B',
    hex: '01 B3 01 00 00 00 00 B5',
  },
  {
    id: 'read-b2',
    label: 'Lettura B2 (Parametri)',
    detail: 'Impostazioni regolatore · 64 B',
    hex: '01 B2 01 00 00 00 00 B4',
  },
  {
    id: 'read-b1',
    label: 'Lettura B1 (Dump)',
    detail: 'Stato, parametri e misure · 93 B',
    hex: '01 B1 01 00 00 00 00 B3',
  },
];

export const RAW_SLOT_LABELS = [
  { index: 0, slot: 'B0', role: 'IND' },
  { index: 1, slot: 'B1', role: 'CMD' },
  { index: 2, slot: 'B2', role: 'COD' },
  { index: 3, slot: 'B3', role: 'D1' },
  { index: 4, slot: 'B4', role: 'D2' },
  { index: 5, slot: 'B5', role: 'D3' },
  { index: 6, slot: 'B6', role: 'D4' },
  { index: 7, slot: 'B7', role: 'CHK' },
] as const;

let cachedCapabilities: LinkDiagCapabilities | null = null;
let capabilitiesPromise: Promise<LinkDiagCapabilities> | null = null;

function parseCapabilities(rawText: string): LinkDiagCapabilities {
  return {
    deviceInfoSupported: rawText.includes('"/api/v1/device/info"'),
    deviceInfoRefreshSupported: rawText.includes('"/api/v1/device/info/refresh"'),
    identityConfirmSupported: rawText.includes('"/api/v1/link/identity/confirm"'),
    probed: true,
  };
}

/**
 * Controlla `/api/v1/openapi.json` una sola volta per sessione per verificare la
 * disponibilità delle rotte `be-80` e `be-83` ed evitare 404 automatici in console.
 */
export async function getLinkDiagCapabilities(): Promise<LinkDiagCapabilities> {
  const scenario = getMockScenario();
  if (scenario !== null && scenario !== 'admin') {
    return {
      deviceInfoSupported: false,
      deviceInfoRefreshSupported: false,
      identityConfirmSupported: false,
      probed: false,
    };
  }

  if (cachedCapabilities) {
    return cachedCapabilities;
  }
  if (capabilitiesPromise) {
    return capabilitiesPromise;
  }

  capabilitiesPromise = (async () => {
    try {
      const res = await fetch('/api/v1/openapi.json', {
        headers: { Accept: 'application/json' },
        cache: 'no-cache',
      });
      if (!res.ok) {
        return {
          deviceInfoSupported: false,
          deviceInfoRefreshSupported: false,
          identityConfirmSupported: false,
          probed: false,
        };
      }
      const text = await res.text();
      const caps = parseCapabilities(text);
      cachedCapabilities = caps;
      return caps;
    } catch {
      return {
        deviceInfoSupported: false,
        deviceInfoRefreshSupported: false,
        identityConfirmSupported: false,
        probed: false,
      };
    } finally {
      capabilitiesPromise = null;
    }
  })();

  return capabilitiesPromise;
}

function readNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function extractCount(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return val;
  }
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    if (typeof rec.total === 'number' && Number.isFinite(rec.total)) return Math.max(0, rec.total);
    if (typeof rec.count === 'number' && Number.isFinite(rec.count)) return Math.max(0, rec.count);
    let sum = 0;
    for (const v of Object.values(rec)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) sum += v;
    }
    return sum;
  }
  return 0;
}

export function normalizeLinkData(raw: Schemas['Link'] | null | undefined): NormalizedLinkData {
  if (!raw) {
    return {
      status: 'offline',
      identityOk: true,
      txBytes: 0,
      rxBytes: 0,
      totalBytes: 0,
      txPct: 0,
      rxPct: 0,
      intruders: 0,
      rejected: 0,
      framesOk: 0,
      framesTimeout: 0,
      framesChecksum: 0,
      framesResync: 0,
      framesTotal: 0,
      okRatePct: null,
    };
  }

  const txBytes = readNum(raw.bytes?.tx);
  const rxBytes = readNum(raw.bytes?.rx);
  const totalBytes = txBytes + rxBytes;
  const txPct = totalBytes > 0 ? Math.round((txBytes / totalBytes) * 1000) / 10 : 0;
  const rxPct = totalBytes > 0 ? Math.round((100 - txPct) * 10) / 10 : 0;

  const framesRec = (raw.frames && typeof raw.frames === 'object' ? raw.frames : {}) as Record<
    string,
    unknown
  >;
  const framesOk = readNum(framesRec.ok);
  const framesTimeout = readNum(framesRec.timeout);
  const framesChecksum = readNum(framesRec.checksum);
  const framesResync = readNum(framesRec.resync);
  const framesTotal = framesOk + framesTimeout + framesChecksum + framesResync;
  const okRatePct = framesTotal > 0 ? Math.round((framesOk / framesTotal) * 1000) / 10 : null;

  return {
    status: raw.status || 'offline',
    identityOk: Boolean(raw.identity_ok),
    txBytes,
    rxBytes,
    totalBytes,
    txPct,
    rxPct,
    intruders: readNum(raw.intruders),
    rejected: extractCount(raw.rejected),
    framesOk,
    framesTimeout,
    framesChecksum,
    framesResync,
    framesTotal,
    okRatePct,
  };
}

export function linkStatusMeta(status: string): {
  label: string;
  code: string;
  desc: string;
  tone: string;
} {
  switch (status) {
    case 'online':
      return {
        label: 'Collegato',
        code: 'ONLINE',
        desc: 'Elfin-EE11A connesso via TCP e regolatore RS485 reattivo.',
        tone: 'var(--energy-float)',
      };
    case 'silent':
      return {
        label: 'Regolatore muto',
        code: 'SILENT',
        desc: 'Connessione TCP aperta, ma il regolatore non risponde ai frame RS485.',
        tone: 'var(--risk-caution)',
      };
    default:
      return {
        label: 'Scollegato',
        code: 'OFFLINE',
        desc: 'Nessuna connessione attiva da Elfin-EE11A (SIM 4G giù o uscita LOAD spenta).',
        tone: 'var(--risk-critical)',
      };
  }
}

export function outcomeMeta(outcome: string): {
  label: string;
  shortLabel: string;
  tone: string;
} {
  switch (outcome) {
    case 'ok':
      return { label: 'Valido', shortLabel: 'OK', tone: 'var(--energy-float)' };
    case 'timeout':
      return { label: 'Timeout', shortLabel: 'TIMEOUT', tone: 'var(--risk-caution)' };
    case 'checksum':
      return { label: 'Checksum', shortLabel: 'CHECKSUM', tone: 'var(--risk-danger)' };
    case 'resync':
      return { label: 'Resync', shortLabel: 'RESYNC', tone: 'var(--risk-critical)' };
    default:
      return { label: outcome.toUpperCase(), shortLabel: outcome.toUpperCase(), tone: 'var(--ink-secondary)' };
  }
}

export function splitHexBytes(hex: string): string[] {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (!clean) return [];
  const out: string[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    out.push(clean.slice(i, i + 2));
  }
  return out;
}

function c0ActionLabel(codeByte: string): string {
  switch (codeByte) {
    case '01':
      return 'Consenti carica';
    case '02':
      return 'Blocca carica';
    case '03':
      return 'Uscita DC ON';
    case '04':
      return 'Uscita DC OFF';
    case '05':
      return 'Silenzia cicalino';
    case '06':
      return 'Retroilluminazione';
    default:
      return `Azione C0 ${codeByte}`;
  }
}

function eeErrorLabel(reasonByte: string): string {
  switch (reasonByte) {
    case '01':
      return 'Rifiuto EE · stato non consente';
    case '02':
      return 'Rifiuto EE · parametro ignoto';
    case '03':
      return 'Rifiuto EE · dato fuori limite';
    default:
      return `Rifiuto EE (${reasonByte})`;
  }
}

export function describeFrame(
  bytes: string[],
  dir: string,
  outcome: string,
): { tag: string; detail: string } {
  if (bytes.length === 0) {
    return {
      tag: outcome === 'timeout' ? 'TIMEOUT' : 'VUOTO',
      detail: outcome === 'timeout' ? 'Nessuna risposta sul bus entro 3 s' : 'Frame vuoto',
    };
  }
  const cmd = bytes[1] || '??';
  const cod = bytes[2] || '??';

  if (cmd === 'B3' || cmd === 'A3') {
    return {
      tag: cmd,
      detail: dir === 'tx' ? 'Richiesta misure live' : `Misure live (${bytes.length} B)`,
    };
  }
  if (cmd === 'B2' || cmd === 'A2') {
    return {
      tag: cmd,
      detail: dir === 'tx' ? 'Richiesta impostazioni' : `Parametri (${bytes.length} B)`,
    };
  }
  if (cmd === 'B1' || cmd === 'A1') {
    return {
      tag: cmd,
      detail: dir === 'tx' ? 'Richiesta dump B1' : `Dump completo (${bytes.length} B)`,
    };
  }
  if (cmd === 'C0') {
    return {
      tag: `C0 ${cod}`,
      detail: dir === 'tx' ? `Comando: ${c0ActionLabel(cod)}` : `Eco: ${c0ActionLabel(cod)}`,
    };
  }
  if (cmd === 'D0' || cmd === 'DB') {
    return {
      tag: `${cmd} ${cod}`,
      detail: dir === 'tx' ? `Scrittura param 0x${cod}` : `Eco scrittura 0x${cod}`,
    };
  }
  if (cmd === 'EE') {
    return {
      tag: `EE ${cod}`,
      detail: eeErrorLabel(cod),
    };
  }
  if (cmd === 'DF') {
    return {
      tag: 'DF',
      detail: 'Impostazione orologio',
    };
  }
  if (cmd === 'DE') {
    return {
      tag: 'DE',
      detail: 'Cambio baud seriale',
    };
  }
  return {
    tag: cmd,
    detail: `Frame ${bytes.length} byte`,
  };
}

export function formatFrameTimeMs(unixMs: number, tz = 'Europe/Rome'): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) return '—';
  const date = new Date(unixMs);
  const ms = String(((unixMs % 1000) + 1000) % 1000).padStart(3, '0');
  try {
    const hms = new Intl.DateTimeFormat('it-IT', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
    return `${hms}.${ms}`;
  } catch {
    const hms = new Intl.DateTimeFormat('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
    return `${hms}.${ms}`;
  }
}

export function formatByteHex(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function computeAmpinvtChecksum(firstSevenBytes: number[]): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum = (sum + (firstSevenBytes[i] ?? 0)) & 0xff;
  }
  return sum;
}

export function validateRawSlots(slots: string[]): RawValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsedBytes: number[] = [];

  let complete = true;
  for (let i = 0; i < 8; i++) {
    const clean = (slots[i] ?? '').trim().toUpperCase();
    if (!/^[0-9A-F]{2}$/.test(clean)) {
      complete = false;
      parsedBytes.push(0);
    } else {
      parsedBytes.push(parseInt(clean, 16));
    }
  }

  const spacedHex = slots
    .map((s) => {
      const c = s.trim().toUpperCase();
      return /^[0-9A-F]{2}$/.test(c) ? c : c.padEnd(2, '_');
    })
    .join(' ');

  if (!complete) {
    errors.push('Compila tutti gli 8 byte esadecimali (due cifre 00–FF per slot).');
    return {
      valid: false,
      complete: false,
      bytes: parsedBytes,
      spacedHex,
      computedChecksum: null,
      checksumMatch: false,
      serverWillReject: false,
      errors,
      warnings,
      summary: 'Frame incompleto',
    };
  }

  const expectedChk = computeAmpinvtChecksum(parsedBytes.slice(0, 7));
  const checksumMatch = parsedBytes[7] === expectedChk;
  let serverWillReject = false;

  if (parsedBytes[0] !== 0x01) {
    serverWillReject = true;
    errors.push(`Indirizzo B0 = 0x${formatByteHex(parsedBytes[0])} non ammesso (il server accetta solo 01).`);
  }
  if (!checksumMatch) {
    serverWillReject = true;
    errors.push(
      `Checksum B7 = 0x${formatByteHex(parsedBytes[7])} errato (atteso 0x${formatByteHex(expectedChk)}).`,
    );
  }

  const cmd = parsedBytes[1];
  const code = parsedBytes[2];
  if (cmd === 0xde) {
    serverWillReject = true;
    errors.push('Comando 0xDE (cambio baud seriale) vietato dal codec del server.');
  } else if (cmd === 0xee) {
    serverWillReject = true;
    errors.push('0xEE è un codice di risposta errore, non una richiesta valida.');
  } else if ((cmd === 0xd0 || cmd === 0xdb) && (code === 0x0a || code === 0x11)) {
    serverWillReject = true;
    errors.push(
      `Scrittura parametro 0x${formatByteHex(code)} (${code === 0x0a ? 'tensione nominale' : 'codice modello'}) vietata dal codec.`,
    );
  } else if (cmd === 0xc0 && (code === 0x02 || code === 0x04)) {
    serverWillReject = true;
    errors.push(
      `Comando C0 ${formatByteHex(code)} rifiutato in formato RAW (esiste solo a tempo dalla sezione Controllo).`,
    );
  }

  const desc = describeFrame(
    parsedBytes.map(formatByteHex),
    'tx',
    'ok',
  );
  if (!serverWillReject && (cmd === 0xd0 || cmd === 0xdb || cmd === 0xc0 || cmd === 0xdf)) {
    warnings.push('Frame di controllo/scrittura inviato senza verifiche di registro: richiede conferma critica e MFA.');
  }

  return {
    valid: errors.length === 0,
    complete: true,
    bytes: parsedBytes,
    spacedHex,
    computedChecksum: expectedChk,
    checksumMatch,
    serverWillReject,
    errors,
    warnings,
    summary: `${desc.tag} · ${desc.detail}`,
  };
}

export function buildMockLinkAndFrames(
  scenario: Exclude<MockScenario, null>,
): { link: Schemas['Link']; frames: Schemas['Frame'][]; deviceInfo: DeviceInfo | null } {
  const nowMs = Date.now();
  if (scenario === 'empty') {
    return {
      link: {
        status: 'offline',
        identity_ok: true,
        bytes: { tx: 0, rx: 0 },
        rejected: 0,
        intruders: 0,
        frames: { ok: 0, timeout: 0, checksum: 0, resync: 0 },
      },
      frames: [],
      deviceInfo: null,
    };
  }

  if (scenario === 'stale' || scenario === 'offline') {
    const t0 = nowMs - 4_380_000;
    return {
      link: {
        status: 'offline',
        identity_ok: true,
        bytes: { tx: 14_820, rx: 68_490 },
        rejected: 1,
        intruders: 0,
        frames: { ok: 72, timeout: 6, checksum: 1, resync: 0 },
      },
      frames: [
        { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: t0 - 30_200 },
        {
          dir: 'rx',
          hex: '01b301000002000204be0000003d0000002d000000000348000197e0000000000000000084',
          outcome: 'ok',
          unix_ms: t0 - 30_040,
        },
        { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: t0 - 3_100 },
        { dir: 'rx', hex: '', outcome: 'timeout', unix_ms: t0 - 100 },
        { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: t0 },
        { dir: 'rx', hex: '', outcome: 'timeout', unix_ms: t0 + 3_000 },
      ],
      deviceInfo: null,
    };
  }

  if (scenario === 'alarm') {
    return {
      link: {
        status: 'online',
        identity_ok: true,
        bytes: { tx: 22_140, rx: 102_840 },
        rejected: 2,
        intruders: 1,
        frames: { ok: 74, timeout: 3, checksum: 2, resync: 1 },
      },
      frames: [
        { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: nowMs - 9_400 },
        {
          dir: 'rx',
          hex: '01b301024002000e047600000036000000150000000000be000196e70000000000000000aa',
          outcome: 'ok',
          unix_ms: nowMs - 9_230,
        },
        { dir: 'tx', hex: '01b20100000000b4', outcome: 'ok', unix_ms: nowMs - 6_100 },
        { dir: 'rx', hex: '01b201010101ff', outcome: 'checksum', unix_ms: nowMs - 5_950 },
        { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: nowMs - 3_150 },
        {
          dir: 'rx',
          hex: '01b301024002000e047600000036000000150000000000be000196e70000000000000000aa',
          outcome: 'ok',
          unix_ms: nowMs - 2_980,
        },
      ],
      deviceInfo: null,
    };
  }

  return {
    link: {
      status: 'online',
      identity_ok: true,
      bytes: { tx: 18_420, rx: 91_280 },
      rejected: 0,
      intruders: 0,
      frames: { ok: 79, timeout: 1, checksum: 0, resync: 0 },
    },
    frames: [
      { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: nowMs - 6_300 },
      {
        dir: 'rx',
        hex: '01b301000503019c0568070300d80000008e00000000065400019d23000000000000000089',
        outcome: 'ok',
        unix_ms: nowMs - 6_140,
      },
      { dir: 'tx', hex: '01b30100000000b5', outcome: 'ok', unix_ms: nowMs - 3_200 },
      {
        dir: 'rx',
        hex: '01b301000503019c0568070300d80000008e00000000065400019d23000000000000000089',
        outcome: 'ok',
        unix_ms: nowMs - 3_040,
      },
    ],
    deviceInfo: null,
  };
}
