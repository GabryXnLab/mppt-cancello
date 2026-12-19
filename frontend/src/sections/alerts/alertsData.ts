import type { NotifyChannelConfig, Schemas } from '@/core/api/types';
import { getMockScenario } from '@/core/mock/scenarios';

export type AlertPriority = 'urgent' | 'high' | 'default' | 'low';
export type AlertLifecycle = 'open' | 'acked' | 'resolved';
export type AlertStatusFilter = 'all' | 'open' | 'resolved';
export type AlertPriorityFilter = 'all' | AlertPriority;

export interface NormalizedAlert {
  id: number | null;
  uid: string;
  key: string;
  title: string;
  body: string;
  priority: AlertPriority;
  state: AlertLifecycle;
  rawState: string;
  openedAt: number | null;
  resolvedAt: number | null;
  lastSent: number | null;
  ackedAt: number | null;
  ackedBy: string | null;
  repeats: number;
  suppressed: number;
  fromLiveState: boolean;
}

export interface AlertApiCapabilities {
  ackSupported: boolean;
  channelsSupported: boolean;
  probed: boolean;
}

export interface PriorityMeta {
  id: AlertPriority;
  label: string;
  shortLabel: string;
  colorVar: string;
  dimVar: string;
  weight: number;
}

export const PRIORITY_META: Record<AlertPriority, PriorityMeta> = {
  urgent: {
    id: 'urgent',
    label: 'Urgente',
    shortLabel: 'URGENTE',
    colorVar: 'var(--risk-critical)',
    dimVar: 'var(--risk-critical-dim)',
    weight: 4,
  },
  high: {
    id: 'high',
    label: 'Alta',
    shortLabel: 'ALTA',
    colorVar: 'var(--risk-danger)',
    dimVar: 'var(--risk-danger-dim)',
    weight: 3,
  },
  default: {
    id: 'default',
    label: 'Media',
    shortLabel: 'MEDIA',
    colorVar: 'var(--risk-caution)',
    dimVar: 'var(--risk-caution-dim)',
    weight: 2,
  },
  low: {
    id: 'low',
    label: 'Bassa',
    shortLabel: 'BASSA',
    colorVar: 'var(--ink-muted)',
    dimVar: 'rgba(96, 102, 117, 0.2)',
    weight: 1,
  },
};

export const PRIORITY_ORDER: AlertPriority[] = ['urgent', 'high', 'default', 'low'];

export const DEFAULT_PREDISPOSED_CHANNELS: Array<{
  channel: 'ntfy' | 'telegram';
  displayName: string;
  transportHint: string;
  config: NotifyChannelConfig;
}> = [
  {
    channel: 'ntfy',
    displayName: 'ntfy',
    transportHint: 'Notifiche push HTTP con priorità diretta',
    config: { channel: 'ntfy', enabled: true, min_priority: 'default' },
  },
  {
    channel: 'telegram',
    displayName: 'Telegram',
    transportHint: 'Messaggi su chat o topic dedicato',
    config: { channel: 'telegram', enabled: true, min_priority: 'default' },
  },
];

let cachedCapabilities: AlertApiCapabilities | null = null;
let capabilitiesPromise: Promise<AlertApiCapabilities> | null = null;

function parseOpenApiCapabilities(rawText: string): AlertApiCapabilities {
  let ackSupported = false;
  let channelsSupported = false;

  try {
    const parsed = JSON.parse(rawText) as { paths?: Record<string, unknown> };
    if (parsed && typeof parsed === 'object' && parsed.paths && typeof parsed.paths === 'object') {
      const pathKeys = Object.keys(parsed.paths);
      ackSupported = pathKeys.some((p) => /^\/api\/v1\/alerts\/\{[^}]+\}\/ack$/.test(p));
      channelsSupported = Object.prototype.hasOwnProperty.call(
        parsed.paths,
        '/api/v1/notify/channels',
      );
      return { ackSupported, channelsSupported, probed: true };
    }
  } catch {
    // Fallback testuale se il JSON fosse parziale
  }

  ackSupported = rawText.includes('/api/v1/alerts/{id}/ack');
  channelsSupported = rawText.includes('/api/v1/notify/channels');
  return { ackSupported, channelsSupported, probed: true };
}

/**
 * Ispeziona `/api/v1/openapi.json` una sola volta per sessione per verificare la
 * disponibilità delle rotte be-78 (`/alerts/{id}/ack`) e be-79 (`/notify/channels`),
 * evitando chiamate 404 automatiche in console durante lo stato `real`.
 */
export async function getAlertApiCapabilities(): Promise<AlertApiCapabilities> {
  const scenario = getMockScenario();
  if (scenario !== null && scenario !== 'admin') {
    return { ackSupported: false, channelsSupported: false, probed: false };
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
        return { ackSupported: false, channelsSupported: false, probed: false };
      }
      const text = await res.text();
      const caps = parseOpenApiCapabilities(text);
      cachedCapabilities = caps;
      return caps;
    } catch {
      return { ackSupported: false, channelsSupported: false, probed: false };
    } finally {
      capabilitiesPromise = null;
    }
  })();

  return capabilitiesPromise;
}

export function normalizePriority(raw: unknown): AlertPriority {
  if (raw === 'urgent' || raw === 'high' || raw === 'default' || raw === 'low') {
    return raw;
  }
  return 'default';
}

function normalizeLifecycle(rawState: string, ackedAt: number | null): AlertLifecycle {
  const s = rawState.toLowerCase();
  if (s === 'resolved' || s === 'closed') return 'resolved';
  if (s === 'acked' || s === 'acknowledged' || ackedAt !== null) return 'acked';
  return 'open';
}

function readNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function readStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

export function normalizeAlertItem(
  raw: Schemas['Alert'] | Record<string, unknown>,
  idx: number,
  fromLiveState: boolean,
): NormalizedAlert | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;

  const id = readNum(rec.id);
  const key = readStr(rec.key) ?? `alert-${id ?? idx}`;
  const rawState = readStr(rec.state) ?? 'open';
  const ackedAt = readNum(rec.acked_at);
  const ackedBy = readStr(rec.acked_by);
  const state = normalizeLifecycle(rawState, ackedAt);
  const priority = normalizePriority(rec.priority);
  const title = readStr(rec.title) ?? 'Avviso di sistema';
  const body = typeof rec.body === 'string' ? rec.body : '';
  const openedAt = readNum(rec.opened_at);
  const resolvedAt = readNum(rec.resolved_at);
  const lastSent = readNum(rec.last_sent);
  const repeats = readNum(rec.repeats) ?? (fromLiveState ? 1 : 0);
  const suppressed = readNum(rec.suppressed) ?? 0;

  const uid = id !== null ? `id:${id}` : `key:${key}:${state}:${idx}`;

  return {
    id,
    uid,
    key,
    title,
    body,
    priority,
    state,
    rawState,
    openedAt,
    resolvedAt,
    lastSent,
    ackedAt,
    ackedBy,
    repeats,
    suppressed,
    fromLiveState,
  };
}

function lifecycleOrder(state: AlertLifecycle): number {
  switch (state) {
    case 'open':
      return 0;
    case 'acked':
      return 1;
    case 'resolved':
      return 2;
  }
}

/**
 * Unisce gli episodi completi da `GET /alerts` con gli avvisi in tempo reale
 * presenti in `appState.value.alerts` (e negli scenari `?__state=alarm`).
 */
export function mergeAlerts(
  apiAlerts: Schemas['Alert'][],
  liveRawAlerts: Array<Record<string, unknown>> | null | undefined,
): NormalizedAlert[] {
  const merged: NormalizedAlert[] = [];

  for (let i = 0; i < apiAlerts.length; i++) {
    const item = normalizeAlertItem(apiAlerts[i], i, false);
    if (item) merged.push(item);
  }

  if (Array.isArray(liveRawAlerts)) {
    for (let i = 0; i < liveRawAlerts.length; i++) {
      const liveItem = normalizeAlertItem(liveRawAlerts[i], i, true);
      if (!liveItem) continue;

      const matchIdx = merged.findIndex((existing) => {
        if (liveItem.id !== null && existing.id !== null && existing.id === liveItem.id) {
          return true;
        }
        return existing.key === liveItem.key && existing.state !== 'resolved' && liveItem.state !== 'resolved';
      });

      if (matchIdx >= 0) {
        const prev = merged[matchIdx];
        merged[matchIdx] = {
          ...prev,
          title: liveItem.title || prev.title,
          body: liveItem.body || prev.body,
          priority: liveItem.priority || prev.priority,
          state: liveItem.state,
          rawState: liveItem.rawState,
          openedAt: liveItem.openedAt ?? prev.openedAt,
          resolvedAt: liveItem.resolvedAt ?? prev.resolvedAt,
          lastSent: liveItem.lastSent ?? prev.lastSent,
          ackedAt: liveItem.ackedAt ?? prev.ackedAt,
          ackedBy: liveItem.ackedBy ?? prev.ackedBy,
          repeats: Math.max(prev.repeats, liveItem.repeats),
          suppressed: Math.max(prev.suppressed, liveItem.suppressed),
          fromLiveState: true,
        };
      } else {
        merged.unshift(liveItem);
      }
    }
  }

  merged.sort((a, b) => {
    const lo = lifecycleOrder(a.state) - lifecycleOrder(b.state);
    if (lo !== 0) return lo;
    const ta = a.openedAt ?? a.lastSent ?? 0;
    const tb = b.openedAt ?? b.lastSent ?? 0;
    if (ta !== tb) return tb - ta;
    return (b.id ?? 0) - (a.id ?? 0);
  });

  return merged;
}

export function highestActivePriority(alerts: NormalizedAlert[]): AlertPriority | null {
  let best: AlertPriority | null = null;
  let bestWeight = 0;
  for (const a of alerts) {
    if (a.state === 'resolved') continue;
    const w = PRIORITY_META[a.priority].weight;
    if (w > bestWeight) {
      bestWeight = w;
      best = a.priority;
    }
  }
  return best;
}

export function channelDisplayName(channel: string): string {
  switch (channel.toLowerCase()) {
    case 'ntfy':
      return 'ntfy';
    case 'telegram':
      return 'Telegram';
    default:
      return channel;
  }
}

export function roleLabelIt(role: string | null | undefined): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'operator':
      return 'Operatore';
    case 'viewer':
      return 'Lettore';
    default:
      return 'Nessun ruolo';
  }
}
