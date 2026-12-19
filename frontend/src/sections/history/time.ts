/**
 * Utilità temporali fuso-consapevoli (default Europe/Rome) e formattazioni
 * compatte per oscilloscopio, cronografo solare e salute batteria.
 */

const DEFAULT_TZ = 'Europe/Rome';

const partsFmtCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = partsFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    partsFmtCache.set(tz, fmt);
  }
  return fmt;
}

function getTzParts(unixSec: number, tz: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = getPartsFormatter(tz).formatToParts(new Date(unixSec * 1000));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: map.hour ?? 0,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/**
 * Converte una data/ora civile locale nel fuso `tz` in secondi Unix.
 * Converge in due passi anche nei giorni di transizione DST.
 */
export function zonedToUnixSec(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tz = DEFAULT_TZ,
): number {
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = Math.floor(targetUtcMs / 1000);
  for (let i = 0; i < 2; i++) {
    const p = getTzParts(guess, tz);
    const actualUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diffSec = Math.round((targetUtcMs - actualUtcMs) / 1000);
    if (diffSec === 0) break;
    guess += diffSec;
  }
  return guess;
}

/** Restituisce [inizioGiornoUnix, fineGiornoUnix] (00:00:00 .. 23:59:59) per `YYYY-MM-DD` nel fuso `tz`. */
export function localDayBounds(dateStr: string, tz = DEFAULT_TZ): [number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const start = zonedToUnixSec(year, month, day, 0, 0, 0, tz);
  const nextUtc = new Date(Date.UTC(year, month - 1, day + 1));
  const endExclusive = zonedToUnixSec(
    nextUtc.getUTCFullYear(),
    nextUtc.getUTCMonth() + 1,
    nextUtc.getUTCDate(),
    0,
    0,
    0,
    tz,
  );
  return [start, Math.max(start + 1, endExclusive - 1)];
}

/** Formatta unixSec come valore `YYYY-MM-DDTHH:MM` nel fuso `tz` per `<input type="datetime-local">`. */
export function toDateTimeLocalInput(unixSec: number, tz = DEFAULT_TZ): string {
  const p = getTzParts(unixSec, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** Parsa `YYYY-MM-DDTHH:MM` nel fuso `tz` e restituisce secondi Unix. */
export function fromDateTimeLocalInput(value: string, tz = DEFAULT_TZ): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  return zonedToUnixSec(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    m[6] ? Number(m[6]) : 0,
    tz,
  );
}

/** Restituisce `YYYY-MM-DD` per un timestamp unix nel fuso `tz`. */
export function unixToLocalDateStr(unixSec: number, tz = DEFAULT_TZ): string {
  const p = getTzParts(unixSec, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

const WEEKDAYS_IT = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
const MONTHS_IT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

/** Formatta `YYYY-MM-DD` come `09 dic · Mer`. */
export function formatDayLabelIt(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return dateStr;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const wd = WEEKDAYS_IT[utc.getUTCDay()] ?? '';
  const mo = MONTHS_IT[month - 1] ?? m[2];
  return `${String(day).padStart(2, '0')} ${mo} · ${wd}`;
}

/** Formatta `YYYY-MM-DD` come `09/12` per assi stretti. */
export function formatShortDate(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}`;
  if (parts.length === 2) return `${MONTHS_IT[Number(parts[1]) - 1] ?? parts[1]} ${parts[0].slice(2)}`;
  return dateStr;
}

/** Formatta etichette periodo per `/energy` (`day`, `month`, `year`). */
export function formatEnergyPeriod(period: string, by: 'day' | 'month' | 'year'): string {
  if (by === 'day') {
    const parts = period.split('-');
    if (parts.length === 3) {
      return `${parts[2]} ${MONTHS_IT[Number(parts[1]) - 1] ?? parts[1]} ${parts[0]}`;
    }
  }
  if (by === 'month') {
    const parts = period.split('-');
    if (parts.length === 2) {
      return `${MONTHS_IT[Number(parts[1]) - 1] ?? parts[1]} ${parts[0]}`;
    }
  }
  return period;
}

/** Formatta timestamp per tick asse X dell'oscilloscopio in base all'ampiezza finestra. */
export function formatAxisTimestamp(unixSec: number, spanSec: number, tz = DEFAULT_TZ): string {
  const p = getTzParts(unixSec, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (spanSec <= 86400 + 3600) {
    return `${pad(p.hour)}:${pad(p.minute)}`;
  }
  if (spanSec <= 7 * 86400 + 3600) {
    return `${pad(p.day)}/${pad(p.month)} ${pad(p.hour)}:${pad(p.minute)}`;
  }
  return `${pad(p.day)} ${MONTHS_IT[p.month - 1] ?? pad(p.month)}`;
}

/** Formatta orario breve `HH:MM` nel fuso `tz`. */
export function formatHm(unixSec: number | null | undefined, tz = DEFAULT_TZ): string {
  if (!unixSec) return '—';
  const p = getTzParts(unixSec, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Formattta data + ora completa `DD/MM HH:MM:SS` nel fuso `tz`. */
export function formatStampFull(unixSec: number, tz = DEFAULT_TZ): string {
  const p = getTzParts(unixSec, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(p.day)}/${pad(p.month)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}
