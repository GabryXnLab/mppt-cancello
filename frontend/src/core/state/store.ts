import { computed, signal } from '@preact/signals';
import { ApiError, getAutomation, getMeta, getState } from '../api/client';
import { MpptStream, type StreamConnectionState } from '../api/stream';
import type { Schemas } from '../api/types';
import { buildMockState, getMockScenario } from '../mock/scenarios';
import { authClockSec, authStatus } from '../auth/store';

const CACHE_KEY = 'mppt_last_state_v1';

interface CachedStatePayload {
  savedAt: number;
  state: Schemas['State'];
}

export const metaInfo = signal<Schemas['Meta'] | null>(null);
export const appState = signal<Schemas['State'] | null>(null);
export const automationState = signal<Schemas['Automation'] | null>(null);
export const stateLoading = signal<boolean>(true);
export const stateError = signal<string | null>(null);
export const streamStatus = signal<StreamConnectionState>('idle');
const STREAM_LABELS: Record<StreamConnectionState, string> = {
  idle: 'inattivo',
  connecting: 'connessione',
  open: 'attivo',
  reconnecting: 'riconnessione',
  paused_hidden: 'in pausa',
};
export const streamLabel = computed(() => STREAM_LABELS[streamStatus.value]);
export const liveEnabled = signal<boolean>(false);
export const fromOfflineCache = signal<boolean>(false);
export const cachedAtTs = signal<number | null>(null);
export const nowSec = signal<number>(Math.floor(Date.now() / 1000));

// Bus leggero per gli eventi SSE diretti a Piano, Registro e Avvisi
type ActionListener = (ev: Schemas['ActionEventData']) => void;
type RuleListener = (ev: Schemas['RuleEventData']) => void;

const actionListeners = new Set<ActionListener>();
const ruleListeners = new Set<RuleListener>();

export function subscribeActionEvents(fn: ActionListener): () => void {
  actionListeners.add(fn);
  return () => actionListeners.delete(fn);
}

export function subscribeRuleEvents(fn: RuleListener): () => void {
  ruleListeners.add(fn);
  return () => ruleListeners.delete(fn);
}

// Età calcolata in tempo reale del campione
export const sampleAgeS = computed<number | null>(() => {
  const sample = appState.value?.sample;
  if (!sample) return null;
  if (typeof sample.ts === 'number') {
    return Math.max(0, nowSec.value - sample.ts);
  }
  return sample.age_s ?? null;
});

export const isStale = computed<boolean>(() => {
  if (fromOfflineCache.value) return true;
  const st = appState.value;
  if (!st || !st.sample) return true;
  if (st.sample.stale) return true;
  if (st.link.status !== 'online') return true;
  const age = sampleAgeS.value;
  return age !== null && age > 120;
});

export const openAlertsCount = computed<number>(() => {
  const alerts = appState.value?.alerts;
  if (!alerts) return 0;
  return alerts.filter((a) => (a as { state?: string }).state !== 'resolved').length;
});

export const isAutomationPaused = computed<boolean>(() => Boolean(automationState.value?.paused));

function loadCachedState(): CachedStatePayload | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedStatePayload;
    if (parsed && parsed.state) return parsed;
    return null;
  } catch {
    return null;
  }
}

function saveCachedState(state: Schemas['State']): void {
  try {
    const payload: CachedStatePayload = {
      savedAt: Math.floor(Date.now() / 1000),
      state,
    };
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignora errori di quota localStorage
  }
}

let streamInstance: MpptStream | null = null;
let tickerId: number | null = null;

function ensureTicker(): void {
  if (tickerId !== null) return;
  const update = () => {
    const sec = Math.floor(Date.now() / 1000);
    nowSec.value = sec;
    authClockSec.value = sec;
  };
  tickerId = window.setInterval(() => {
    if (!document.hidden) update();
  }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) update();
  });
}

export async function refreshState(): Promise<void> {
  const scenario = getMockScenario();
  if (scenario === 'loading') {
    stateLoading.value = true;
    return;
  }
  if (scenario === 'error') {
    stateLoading.value = false;
    stateError.value = 'Server di telemetria non raggiungibile (503).';
    return;
  }
  if (scenario === 'empty' || scenario === 'stale' || scenario === 'offline' || scenario === 'alarm') {
    appState.value = buildMockState(scenario);
    fromOfflineCache.value = scenario === 'offline';
    cachedAtTs.value = scenario === 'offline' ? Math.floor(Date.now() / 1000) - 4380 : null;
    stateError.value = null;
    stateLoading.value = false;
    return;
  }

  try {
    const [st, auto] = await Promise.all([
      getState(),
      getAutomation().catch(() => automationState.value),
    ]);
    appState.value = st;
    if (auto) automationState.value = auto;
    fromOfflineCache.value = false;
    cachedAtTs.value = null;
    stateError.value = null;
    saveCachedState(st);
  } catch (err) {
    const msg =
      err instanceof ApiError ? err.detail : 'Impossibile raggiungere il server del cancello';
    stateError.value = msg;
    if (!appState.value) {
      const cached = loadCachedState();
      if (cached) {
        appState.value = cached.state;
        fromOfflineCache.value = true;
        cachedAtTs.value = cached.savedAt;
      }
    } else {
      fromOfflineCache.value = true;
    }
  } finally {
    stateLoading.value = false;
  }
}

export async function startLiveServices(initialLive = false): Promise<void> {
  ensureTicker();
  liveEnabled.value = initialLive;

  getMeta()
    .then((m) => {
      metaInfo.value = m;
    })
    .catch(() => {
      // Meta opzionale
    });

  await refreshState();

  const scenario = getMockScenario();
  if (scenario && scenario !== 'admin') {
    return;
  }

  if (authStatus.value !== 'authenticated') return;

  if (!streamInstance) {
    streamInstance = new MpptStream({
      onStateChange: (s) => {
        streamStatus.value = s;
      },
      onResync: () => {
        void refreshState();
      },
      onEvent: (ev) => {
        const cur = appState.value;
        if (ev.event === 'sample') {
          if (cur) {
            const next: Schemas['State'] = {
              ...cur,
              sample: ev.data.sample ?? cur.sample,
              derived: ev.data.derived ?? cur.derived,
            };
            appState.value = next;
            fromOfflineCache.value = false;
            saveCachedState(next);
          } else {
            void refreshState();
          }
        } else if (ev.event === 'link') {
          if (cur) {
            appState.value = {
              ...cur,
              link: { ...cur.link, status: ev.data.status },
            };
          }
        } else if (ev.event === 'settings') {
          void refreshState();
        } else if (ev.event === 'action') {
          for (const fn of actionListeners) fn(ev.data);
        } else if (ev.event === 'rule') {
          for (const fn of ruleListeners) fn(ev.data);
        } else if ((ev as { event: string }).event === 'alert') {
          // Supporto immediato per be-78 appena disponibile
          void refreshState();
        }
      },
    });
  }

  streamInstance.start(liveEnabled.value);
}

export function stopLiveServices(): void {
  streamInstance?.stop();
}

export function setLiveMode(enabled: boolean): void {
  liveEnabled.value = enabled;
  streamInstance?.setLive(enabled);
}
