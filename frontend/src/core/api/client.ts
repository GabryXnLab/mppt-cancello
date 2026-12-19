import { authToken, emitUnauthorized } from '../auth/token';
import { getMockScenario } from '../mock/scenarios';
import type {
  DeviceInfo,
  DeviceSchemaResponse,
  EnergyResponse,
  HistoryDaysResponse,
  HistoryResponse,
  NotifyChannelConfig,
  Schemas,
  SiteSettings,
  TimedAction,
} from './types';

export class ApiError extends Error {
  status: number;
  code?: string | null;
  title: string;
  detail: string;
  problem?: Schemas['Problem'];

  constructor(
    status: number,
    title: string,
    detail: string,
    code?: string | null,
    problem?: Schemas['Problem'],
  ) {
    super(detail || title);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.code = code;
    this.problem = problem;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

const API_BASE = '/api/v1';

export async function apiFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const scenario = getMockScenario();
  if (scenario === 'error') {
    throw new ApiError(503, 'Servizio non raggiungibile', 'Impossibile contattare il backend del cancello (simulazione errore).', 'link');
  }
  if (scenario === 'loading') {
    await new Promise(() => {
      // Mantiene intenzionalmente lo stato di caricamento nei collaudi __state=loading
    });
  }

  const headers = new Headers();
  if (opts.auth !== false) {
    const token = authToken.value;
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.body);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body,
    signal: opts.signal,
  });

  if (res.status === 401 && opts.auth !== false) {
    emitUnauthorized();
  }

  if (!res.ok) {
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('json')) {
      try {
        const problem = (await res.json()) as Partial<Schemas['Problem']>;
        throw new ApiError(
          res.status,
          problem.title || `Errore ${res.status}`,
          problem.detail || res.statusText || 'Richiesta rifiutata dal server',
          problem.code,
          problem as Schemas['Problem'],
        );
      } catch (err) {
        if (err instanceof ApiError) throw err;
      }
    }
    const text = await res.text().catch(() => '');
    throw new ApiError(res.status, `Errore ${res.status}`, text || res.statusText || 'Errore sconosciuto');
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

// --- Sistema e stato ---
export const getMeta = () => apiFetch<Schemas['Meta']>('/meta', { auth: false });
export const getMe = () => apiFetch<Schemas['Me']>('/me');
export const getState = () => apiFetch<Schemas['State']>('/state');

// --- Storico ed energia ---
export const getHistory = (params: {
  series: string;
  from: number;
  to: number;
  step?: 'auto' | 'raw' | '1m' | '1h' | '1d';
}) => apiFetch<HistoryResponse>(`/history${qs(params)}`);

export const getHistoryDays = (params?: { from?: string; to?: string }) =>
  apiFetch<HistoryDaysResponse>(`/history/days${qs(params || {})}`);

export const getEnergy = (params: { by: 'day' | 'month' | 'year'; from?: string; to?: string }) =>
  apiFetch<EnergyResponse>(`/energy${qs(params)}`);

export async function downloadHistoryCsv(params: {
  series: string;
  from: number;
  to: number;
  step?: string;
}): Promise<void> {
  const token = authToken.value;
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(`${API_BASE}/history/export.csv${qs(params)}`, { headers });
  if (!res.ok) {
    throw new ApiError(res.status, 'Esportazione CSV non riuscita', res.statusText);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cancello-storico-${params.from}-${params.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// --- Dispositivo e impostazioni ---
export const getDeviceSchema = () => apiFetch<DeviceSchemaResponse>('/device/schema');
export const getSettings = () => apiFetch<Schemas['SettingsValues']>('/settings');
export const getSettingsHistory = (params?: { limit?: number; before?: number }) =>
  apiFetch<Schemas['SettingsHistory']>(`/settings/history${qs(params || {})}`);
export const refreshSettings = () => apiFetch<Schemas['Requested']>('/settings/refresh', { method: 'POST' });

// --- Piani e azioni ---
export const planActions = (steps: Schemas['StepBody'][]) =>
  apiFetch<Schemas['Plan']>('/actions/plan', { method: 'POST', body: { steps } });

export const applyPlan = (planId: string, body: Schemas['ApplyBody']) =>
  apiFetch<Schemas['Applied'] | Schemas['ApplyStarted']>(`/actions/${encodeURIComponent(planId)}/apply`, {
    method: 'POST',
    body,
  });

export const getActions = (params?: {
  limit?: number;
  actor?: string;
  state?: string;
  class?: string;
  from?: number;
  to?: number;
}) => apiFetch<Schemas['Actions']>(`/actions${qs(params || {})}`);

// Rotta in arrivo (be-79)
export const getActionDetail = (id: number) =>
  apiFetch<Schemas['ActionRow']>(`/actions/${id}`);

// Rotta in arrivo (be-77)
export const getTimedActions = () =>
  apiFetch<{ items: TimedAction[] }>('/timed');

// --- Profili ---
export const getProfiles = () => apiFetch<Schemas['Profiles']>('/profiles');
export const getProfile = (id: string) => apiFetch<Schemas['Profile']>(`/profiles/${encodeURIComponent(id)}`);
export const putProfile = (id: string, body: Schemas['ProfileBody']) =>
  apiFetch<Schemas['Profile']>(`/profiles/${encodeURIComponent(id)}`, { method: 'PUT', body });
export const deleteProfile = (id: string) =>
  apiFetch<void>(`/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const planProfile = (id: string) =>
  apiFetch<Schemas['Plan']>(`/profiles/${encodeURIComponent(id)}/plan`, { method: 'POST' });

// --- Automazioni, regole, macro, script ---
export const getAutomation = () => apiFetch<Schemas['Automation']>('/automation');
export const pauseAutomation = (duration_s?: number | null) =>
  apiFetch<Schemas['Automation']>('/automation/pause', {
    method: 'POST',
    body: { duration_s: duration_s ?? null } satisfies Schemas['PauseBody'],
  });
export const resumeAutomation = () =>
  apiFetch<Schemas['Automation']>('/automation/resume', { method: 'POST' });

export const getRules = () => apiFetch<Schemas['Rules']>('/rules');
export const createRule = (body: Schemas['Rule'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['RuleItem']>('/rules', { method: 'POST', body });
export const updateRule = (id: string, body: Schemas['Rule'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['RuleItem']>(`/rules/${encodeURIComponent(id)}`, { method: 'PUT', body });
export const deleteRule = (id: string) =>
  apiFetch<void>(`/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const enableRule = (id: string) =>
  apiFetch<Schemas['RuleItem']>(`/rules/${encodeURIComponent(id)}/enable`, { method: 'POST' });
export const disableRule = (id: string) =>
  apiFetch<Schemas['RuleItem']>(`/rules/${encodeURIComponent(id)}/disable`, { method: 'POST' });
export const dryRunRule = (id: string) =>
  apiFetch<Schemas['RuleDryRun']>(`/rules/${encodeURIComponent(id)}/dry-run`, { method: 'POST' });
export const replayRule = (id: string, params?: { from?: number; to?: number }) =>
  apiFetch<Schemas['Replay']>(`/rules/${encodeURIComponent(id)}/replay${qs(params || {})}`, { method: 'POST' });
export const getRuleRuns = (id: string, limit = 50) =>
  apiFetch<Schemas['Runs']>(`/rules/${encodeURIComponent(id)}/runs${qs({ limit })}`);

export const getMacros = () => apiFetch<Schemas['Macros']>('/macros');
export const createMacro = (body: Schemas['Macro'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['MacroItem']>('/macros', { method: 'POST', body });
export const updateMacro = (id: string, body: Schemas['Macro'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['MacroItem']>(`/macros/${encodeURIComponent(id)}`, { method: 'PUT', body });
export const deleteMacro = (id: string) =>
  apiFetch<void>(`/macros/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const enableMacro = (id: string) =>
  apiFetch<Schemas['MacroItem']>(`/macros/${encodeURIComponent(id)}/enable`, { method: 'POST' });
export const disableMacro = (id: string) =>
  apiFetch<Schemas['MacroItem']>(`/macros/${encodeURIComponent(id)}/disable`, { method: 'POST' });
export const dryRunMacro = (id: string) =>
  apiFetch<Schemas['MacroDryRun']>(`/macros/${encodeURIComponent(id)}/dry-run`, { method: 'POST' });
export const planMacro = (id: string) =>
  apiFetch<Schemas['Plan']>(`/macros/${encodeURIComponent(id)}/plan`, { method: 'POST' });
export const getMacroRuns = (id: string, limit = 50) =>
  apiFetch<Schemas['Runs']>(`/macros/${encodeURIComponent(id)}/runs${qs({ limit })}`);

export const getScripts = () => apiFetch<Schemas['Scripts']>('/scripts');
export const createScript = (body: Schemas['Script'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['ScriptItem']>('/scripts', { method: 'POST', body });
export const updateScript = (id: string, body: Schemas['Script'] & Schemas['EnabledFlag']) =>
  apiFetch<Schemas['ScriptItem']>(`/scripts/${encodeURIComponent(id)}`, { method: 'PUT', body });
export const deleteScript = (id: string) =>
  apiFetch<void>(`/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const enableScript = (id: string) =>
  apiFetch<Schemas['ScriptItem']>(`/scripts/${encodeURIComponent(id)}/enable`, { method: 'POST' });
export const disableScript = (id: string) =>
  apiFetch<Schemas['ScriptItem']>(`/scripts/${encodeURIComponent(id)}/disable`, { method: 'POST' });
export const checkScript = (source: string) =>
  apiFetch<Schemas['ScriptCheck']>('/scripts/check', {
    method: 'POST',
    body: { source } satisfies Schemas['ScriptSource'],
  });
export const dryRunScript = (id: string) =>
  apiFetch<Schemas['ScriptDryRun']>(`/scripts/${encodeURIComponent(id)}/dry-run`, { method: 'POST' });
export const getScriptRuns = (id: string, limit = 50) =>
  apiFetch<Schemas['Runs']>(`/scripts/${encodeURIComponent(id)}/runs${qs({ limit })}`);

// --- Avvisi e notifiche ---
export const getAlerts = () => apiFetch<Schemas['Alerts']>('/alerts');
// Rotta in arrivo (be-78)
export const ackAlert = (id: number) =>
  apiFetch<Schemas['Alert']>(`/alerts/${id}/ack`, { method: 'POST' });
export const testNotify = () =>
  apiFetch<Schemas['NotifyTest']>('/notify/test', { method: 'POST' });
// Rotte in arrivo (be-79)
export const getNotifyChannels = () =>
  apiFetch<{ channels: NotifyChannelConfig[] }>('/notify/channels');
export const putNotifyChannels = (channels: NotifyChannelConfig[]) =>
  apiFetch<{ channels: NotifyChannelConfig[] }>('/notify/channels', {
    method: 'PUT',
    body: { channels },
  });

// --- Collegamento, diagnostica, console ---
export const getLink = () => apiFetch<Schemas['Link']>('/link');
export const getFrames = (params?: { limit?: number; since?: number }) =>
  apiFetch<Schemas['Frames']>(`/frames${qs(params || {})}`);
export const planRaw = (hex: string) =>
  apiFetch<Schemas['Plan']>('/raw', {
    method: 'POST',
    body: { hex } satisfies Schemas['RawBody'],
  });
// Rotte in arrivo (be-80, be-83)
export const getDeviceInfo = () => apiFetch<DeviceInfo>('/device/info');
export const refreshDeviceInfo = () =>
  apiFetch<Schemas['Requested']>('/device/info/refresh', { method: 'POST' });
export const confirmLinkIdentity = () =>
  apiFetch<{ identity_ok: boolean }>('/link/identity/confirm', { method: 'POST' });

// --- Accessi e sito ---
export const getMembers = () => apiFetch<Schemas['Members']>('/members');
export const putMember = (body: Schemas['MemberBody']) =>
  apiFetch<Schemas['Member']>('/members', { method: 'PUT', body });

export const getTokens = () => apiFetch<Schemas['Tokens']>('/tokens');
export const createToken = (body: Schemas['TokenBody']) =>
  apiFetch<Schemas['TokenCreated']>('/tokens', { method: 'POST', body });
export const deleteToken = (id: number) =>
  apiFetch<void>(`/tokens/${id}`, { method: 'DELETE' });

// Rotte in arrivo (be-81)
export const getSite = () => apiFetch<SiteSettings>('/site');
export const planSite = (patch: Partial<SiteSettings>) =>
  apiFetch<Schemas['Plan']>('/site/plan', { method: 'POST', body: patch });
