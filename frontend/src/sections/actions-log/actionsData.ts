import { apiFetch } from '@/core/api/client';
import type { Schemas } from '@/core/api/types';
import { getMockScenario } from '@/core/mock/scenarios';
import { resolveActionKeyLabel } from './frameDecoder';

export type ActionKind = 'command' | 'write' | 'clock' | 'raw';
export type ActionKindFilter = 'all' | ActionKind;

export type ActionOutcomeState = 'applied' | 'unverified' | 'rejected' | 'failed' | 'skipped';
export type ActionStateFilter = 'all' | ActionOutcomeState;

export type ActionClass = 'safe' | 'caution' | 'danger' | 'critical';
export type ActionClassFilter = 'all' | ActionClass;

export type ActionPeriodFilter = '24h' | '7g' | '30g' | 'all';

export type ActorCategory =
  | 'all'
  | 'human'
  | 'rule'
  | 'flow'
  | 'system'
  | `exact:${string}`;

export interface ActionNavTarget {
  path: '/automazioni/regole' | '/automazioni/flussi';
  label: string;
  targetId?: string;
}

export interface ParsedActor {
  category: 'human' | 'rule' | 'flow' | 'system';
  badge: string;
  displayLabel: string;
  originLabel: string;
  navTarget: ActionNavTarget | null;
}

export interface NormalizedAction {
  uid: string;
  id: number | null;
  ts: number;
  planId: string | null;
  step: number | null;
  actor: string;
  origin: string | null;
  kind: string;
  key: string | null;
  keyLabel: string;
  riskClass: string;
  tx: string | null;
  rx: string | null;
  before: unknown;
  after: unknown;
  observed: unknown;
  durationS: number | null;
  state: string;
  detail: string | null;
  parsedActor: ParsedActor;
  isOptimistic: boolean;
}

export interface KindMeta {
  tag: string;
  label: string;
}

export const KIND_META: Record<string, KindMeta> = {
  command: { tag: 'CMD', label: 'Comando' },
  write: { tag: 'WR', label: 'Scrittura' },
  clock: { tag: 'CLK', label: 'Orologio' },
  raw: { tag: 'RAW', label: 'Grezzo' },
};

export interface OutcomeMeta {
  label: string;
  shortLabel: string;
  colorVar: string;
  dimVar: string;
}

export const OUTCOME_META: Record<string, OutcomeMeta> = {
  applied: {
    label: 'Applicata',
    shortLabel: 'APPLICATA',
    colorVar: 'var(--energy-float)',
    dimVar: 'var(--energy-float-dim)',
  },
  unverified: {
    label: 'Non verificata',
    shortLabel: 'NON VERIF.',
    colorVar: 'var(--risk-caution)',
    dimVar: 'var(--risk-caution-dim)',
  },
  rejected: {
    label: 'Rifiutata',
    shortLabel: 'RIFIUTATA',
    colorVar: 'var(--risk-danger)',
    dimVar: 'var(--risk-danger-dim)',
  },
  failed: {
    label: 'Fallita',
    shortLabel: 'FALLITA',
    colorVar: 'var(--risk-critical)',
    dimVar: 'var(--risk-critical-dim)',
  },
  skipped: {
    label: 'Saltata',
    shortLabel: 'SALTATA',
    colorVar: 'var(--ink-secondary)',
    dimVar: 'rgba(155, 161, 174, 0.14)',
  },
};

export function getKindMeta(kind: string): KindMeta {
  return KIND_META[kind] ?? { tag: kind.toUpperCase().slice(0, 4) || 'AZ', label: kind || 'Azione' };
}

export function getOutcomeMeta(state: string): OutcomeMeta {
  return (
    OUTCOME_META[state] ?? {
      label: state,
      shortLabel: state.toUpperCase(),
      colorVar: 'var(--ink-secondary)',
      dimVar: 'rgba(155, 161, 174, 0.14)',
    }
  );
}

// --- Sonda OpenAPI in memoria per GET /api/v1/actions/{id} (be-79) ---
let cachedDetailSupported: boolean | null = null;
let detailProbePromise: Promise<boolean> | null = null;

function parseDetailSupportFromOpenApi(rawText: string): boolean {
  try {
    const doc = JSON.parse(rawText) as { paths?: Record<string, unknown> };
    if (doc && typeof doc === 'object' && doc.paths && typeof doc.paths === 'object') {
      return Object.keys(doc.paths).some((p) => /^\/api\/v1\/actions\/\{[^}]+\}$/.test(p));
    }
  } catch {
    // Fallback testuale se la risposta non fosse JSON standard
  }
  return rawText.includes('/api/v1/actions/{id}');
}

/**
 * Controlla una volta per sessione `/api/v1/openapi.json` (in cache in memoria)
 * prima di chiamare `/api/v1/actions/{id}` (be-79), evitando errori 404 automatici in console.
 */
export async function isActionDetailSupported(): Promise<boolean> {
  const scenario = getMockScenario();
  if (scenario !== null && scenario !== 'admin') {
    return false;
  }
  if (cachedDetailSupported !== null) {
    return cachedDetailSupported;
  }
  if (detailProbePromise) {
    return detailProbePromise;
  }

  detailProbePromise = (async () => {
    try {
      const res = await fetch('/api/v1/openapi.json', {
        headers: { Accept: 'application/json' },
        cache: 'no-cache',
      });
      if (!res.ok) {
        return false;
      }
      const text = await res.text();
      const supported = parseDetailSupportFromOpenApi(text);
      cachedDetailSupported = supported;
      return supported;
    } catch {
      return false;
    } finally {
      detailProbePromise = null;
    }
  })();

  return detailProbePromise;
}

/**
 * Carica il registro azioni con i parametri supportati dal server (`kind`, `state`, `limit`).
 */
export async function fetchActionsList(params: {
  kind?: ActionKindFilter;
  state?: ActionStateFilter;
  limit?: number;
}): Promise<Schemas['Actions']> {
  const sp = new URLSearchParams();
  if (params.kind && params.kind !== 'all') {
    sp.set('kind', params.kind);
  }
  if (params.state && params.state !== 'all') {
    sp.set('state', params.state);
  }
  const clampedLimit = Math.max(1, Math.min(200, Math.round(params.limit ?? 200)));
  sp.set('limit', String(clampedLimit));
  const query = sp.toString();
  return apiFetch<Schemas['Actions']>(`/actions${query ? `?${query}` : ''}`);
}

/**
 * Richiede il dettaglio di una singola azione (`be-79`) solo se esposto in OpenAPI.
 */
export async function fetchActionDetailById(id: number): Promise<Schemas['ActionRow'] | null> {
  const supported = await isActionDetailSupported();
  if (!supported) {
    return null;
  }
  return apiFetch<Schemas['ActionRow']>(`/actions/${id}`);
}

/**
 * Analizza `actor`, `origin` e `detail` per classificare la provenienza e costruire
 * eventuali link diretti verso Regole (`/automazioni/regole`) o Macro/Script (`/automazioni/flussi`).
 */
export function parseActorInfo(
  actor: string,
  origin: string | null | undefined,
  detail: string | null | undefined,
): ParsedActor {
  const cleanActor = actor.trim() || 'sconosciuto';
  const originLow = (origin || '').toLowerCase();
  const detailLow = (detail || '').toLowerCase();

  let originLabel = 'API';
  if (originLow === 'automation') originLabel = 'Automazione';
  else if (originLow === 'timed') originLabel = 'A tempo';
  else if (originLow === 'iris') originLabel = 'Iris';
  else if (origin) originLabel = origin;

  if (cleanActor.startsWith('rule:')) {
    const id = cleanActor.slice(5);
    return {
      category: 'rule',
      badge: 'REGOLA',
      displayLabel: `Regola · ${id}`,
      originLabel,
      navTarget: {
        path: '/automazioni/regole',
        label: 'Apri in Regole',
        targetId: id,
      },
    };
  }

  if (cleanActor.startsWith('script:')) {
    const id = cleanActor.slice(7);
    return {
      category: 'flow',
      badge: 'SCRIPT',
      displayLabel: `Script · ${id}`,
      originLabel,
      navTarget: {
        path: '/automazioni/flussi',
        label: 'Apri in Macro e Script',
        targetId: id,
      },
    };
  }

  if (cleanActor.startsWith('macro:')) {
    const id = cleanActor.slice(6);
    return {
      category: 'flow',
      badge: 'MACRO',
      displayLabel: `Macro · ${id}`,
      originLabel,
      navTarget: {
        path: '/automazioni/flussi',
        label: 'Apri in Macro e Script',
        targetId: id,
      },
    };
  }

  if (cleanActor === 'timed' || originLow === 'timed') {
    return {
      category: 'system',
      badge: 'TIMED',
      displayLabel: 'Ritorno automatico (timed)',
      originLabel: 'A tempo',
      navTarget: null,
    };
  }

  if (cleanActor === 'iris' || cleanActor.startsWith('iris:') || originLow === 'iris') {
    return {
      category: 'system',
      badge: 'IRIS',
      displayLabel: cleanActor === 'iris' ? 'Iris' : `Iris · ${cleanActor.replace(/^iris:/, '')}`,
      originLabel: 'Iris',
      navTarget: null,
    };
  }

  if (cleanActor.startsWith('token:')) {
    const tokenId = cleanActor.slice(6);
    const isMacroFlow = detailLow.includes('macro') || detailLow.includes('script');
    return {
      category: 'human',
      badge: 'TOKEN',
      displayLabel: `Token #${tokenId}`,
      originLabel,
      navTarget: isMacroFlow
        ? { path: '/automazioni/flussi', label: 'Apri in Macro e Script' }
        : null,
    };
  }

  if (originLow === 'automation') {
    const isFlow =
      cleanActor.toLowerCase().includes('macro') ||
      cleanActor.toLowerCase().includes('script') ||
      detailLow.includes('macro') ||
      detailLow.includes('script');
    return {
      category: isFlow ? 'flow' : 'rule',
      badge: isFlow ? 'FLUSSO' : 'AUTO',
      displayLabel: cleanActor,
      originLabel,
      navTarget: isFlow
        ? { path: '/automazioni/flussi', label: 'Apri in Macro e Script' }
        : { path: '/automazioni/regole', label: 'Apri in Regole' },
    };
  }

  const mentionsFlow = detailLow.includes('macro') || detailLow.includes('script');
  const shortSub = cleanActor.length > 18 ? `${cleanActor.slice(0, 8)}…${cleanActor.slice(-6)}` : cleanActor;
  return {
    category: 'human',
    badge: 'UTENTE',
    displayLabel: shortSub,
    originLabel,
    navTarget: mentionsFlow
      ? { path: '/automazioni/flussi', label: 'Apri in Macro e Script' }
      : null,
  };
}

export function normalizeActionRow(row: Schemas['ActionRow']): NormalizedAction {
  const key = row.key ?? null;
  const origin = row.origin ?? null;
  const detail = row.detail ?? null;
  return {
    uid: `id:${row.id}`,
    id: row.id,
    ts: row.ts,
    planId: row.plan_id ?? null,
    step: row.step ?? null,
    actor: row.actor,
    origin,
    kind: row.kind,
    key,
    keyLabel: resolveActionKeyLabel(key, row.kind),
    riskClass: row.class,
    tx: row.tx ?? null,
    rx: row.rx ?? null,
    before: row.before ?? null,
    after: row.after ?? null,
    observed: row.observed ?? null,
    durationS: row.duration_s ?? null,
    state: row.state,
    detail,
    parsedActor: parseActorInfo(row.actor, origin, detail),
    isOptimistic: false,
  };
}

function inferKindFromKey(key: string | null | undefined): ActionKind {
  if (key === 'clock') return 'clock';
  if (key === 'raw') return 'raw';
  if (
    key === 'allow_charge' ||
    key === 'block_charge' ||
    key === 'load_on' ||
    key === 'load_off' ||
    key === 'silence_buzzer' ||
    key === 'backlight'
  ) {
    return 'command';
  }
  return 'write';
}

export function mergeSseActionEvent(
  prev: NormalizedAction[],
  ev: Schemas['ActionEventData'],
): NormalizedAction[] {
  const actionId = typeof ev.action_id === 'number' ? ev.action_id : null;
  const key = ev.key ?? null;
  const kind = inferKindFromKey(key);
  const detail = ev.detail ?? null;
  const inferredOrigin =
    ev.actor.startsWith('rule:') || ev.actor.startsWith('script:') || ev.actor.startsWith('macro:')
      ? 'automation'
      : ev.actor === 'timed'
        ? 'timed'
        : 'api';

  const nextRow: NormalizedAction = {
    uid: actionId !== null ? `id:${actionId}` : `sse:${ev.plan_id}:${ev.step}:${ev.ts}`,
    id: actionId,
    ts: ev.ts,
    planId: ev.plan_id,
    step: ev.step,
    actor: ev.actor,
    origin: inferredOrigin,
    kind,
    key,
    keyLabel: resolveActionKeyLabel(key, kind),
    riskClass: ev.class,
    tx: null,
    rx: null,
    before: null,
    after: null,
    observed: null,
    durationS: null,
    state: ev.state,
    detail,
    parsedActor: parseActorInfo(ev.actor, inferredOrigin, detail),
    isOptimistic: true,
  };

  const existingIdx = prev.findIndex((item) => {
    if (actionId !== null && item.id === actionId) return true;
    return item.planId === ev.plan_id && item.step === ev.step && item.ts === ev.ts;
  });

  if (existingIdx >= 0) {
    const existing = prev[existingIdx];
    const merged: NormalizedAction = {
      ...existing,
      ...nextRow,
      kind: existing.kind || nextRow.kind,
      tx: existing.tx,
      rx: existing.rx,
      before: existing.before,
      after: existing.after,
      observed: existing.observed,
      durationS: existing.durationS,
      origin: existing.origin || nextRow.origin,
    };
    const copy = [...prev];
    copy[existingIdx] = merged;
    return copy;
  }

  return [nextRow, ...prev];
}

export interface ClientFilters {
  kind: ActionKindFilter;
  state: ActionStateFilter;
  riskClass: ActionClassFilter;
  actor: ActorCategory;
  period: ActionPeriodFilter;
  search: string;
}

export function periodWindowSeconds(period: ActionPeriodFilter): number | null {
  switch (period) {
    case '24h':
      return 24 * 3600;
    case '7g':
      return 7 * 24 * 3600;
    case '30g':
      return 30 * 24 * 3600;
    case 'all':
      return null;
  }
}

export function filterActions(
  items: NormalizedAction[],
  filters: ClientFilters,
  nowUnix: number,
): NormalizedAction[] {
  const windowSec = periodWindowSeconds(filters.period);
  const cutoffTs = windowSec !== null ? nowUnix - windowSec : null;
  const q = filters.search.trim().toLowerCase();

  return items.filter((item) => {
    if (filters.kind !== 'all' && item.kind !== filters.kind) return false;
    if (filters.state !== 'all' && item.state !== filters.state) return false;
    if (filters.riskClass !== 'all' && item.riskClass !== filters.riskClass) return false;
    if (cutoffTs !== null && item.ts < cutoffTs) return false;

    if (filters.actor !== 'all') {
      if (filters.actor.startsWith('exact:')) {
        const wantedActor = filters.actor.slice(6);
        if (item.actor !== wantedActor) return false;
      } else if (item.parsedActor.category !== filters.actor) {
        return false;
      }
    }

    if (q) {
      const hay = [
        item.id !== null ? `#${item.id}` : '',
        item.key || '',
        item.keyLabel,
        item.actor,
        item.parsedActor.displayLabel,
        item.origin || '',
        item.planId || '',
        item.detail || '',
        item.tx || '',
        item.rx || '',
        item.state,
        item.riskClass,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });
}
