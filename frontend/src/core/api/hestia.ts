let HESTIA_BASE: string =
  import.meta.env?.VITE_HESTIA_URL || 'https://cancello.hestia.metisnet.dev/auth/v1';
// `?.`: lo stesso modulo gira anche in Node (scripts/*.test.mjs, contratto con Hestia), dove `import.meta.env` non c'è.
let HESTIA_ANON_KEY: string = import.meta.env?.VITE_HESTIA_ANON_KEY || '';

/** Solo per gli script in Node (test e contratto contro un Hestia usa e getta): l'app usa le variabili di build. */
export function setHestiaEndpoint(base: string, anonKey: string): void {
  HESTIA_BASE = base;
  HESTIA_ANON_KEY = anonKey;
}

export interface HestiaSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  user?: HestiaUser;
}

export interface HestiaFactor {
  id: string;
  friendly_name?: string;
  factor_type: 'totp' | string;
  status: 'verified' | 'unverified' | string;
  created_at?: string;
}

export interface HestiaUser {
  id: string;
  email?: string;
  factors?: HestiaFactor[];
  /** `temporary_password: true` finché l'utente creato da un admin non cambia la password provvisoria. */
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  banned_until?: string | null;
  last_sign_in_at?: string | null;
  created_at?: string;
}

export interface HestiaEnrollTotpResponse {
  id: string;
  type: 'totp';
  totp: {
    qr_code: string;
    secret: string;
    uri: string;
  };
}

export class HestiaError extends Error {
  status: number;
  isCorsOrNetwork: boolean;
  /** `error_code` di Hestia (es. `email_exists`, `insufficient_aal`, `not_admin`), se c'è. */
  code: string | null;

  constructor(message: string, status = 0, isCorsOrNetwork = false, code: string | null = null) {
    super(message);
    this.name = 'HestiaError';
    this.status = status;
    this.isCorsOrNetwork = isCorsOrNetwork;
    this.code = code;
  }
}

export function isHestiaConfigured(): boolean {
  return Boolean(HESTIA_ANON_KEY);
}

/** Dato il token rifiutato, restituisce quello rinnovato (o `null` se la sessione non si può rinnovare). */
type TokenRenewer = (staleAccessToken: string) => Promise<string | null>;
let tokenRenewer: TokenRenewer | null = null;

/** Lo registra lo store di autenticazione, che possiede il refresh token. */
export function setHestiaTokenRenewer(fn: TokenRenewer | null): void {
  tokenRenewer = fn;
}

async function hestiaFetch<T>(
  path: string,
  opts: { method?: string; body?: unknown; accessToken?: string; retried?: boolean } = {},
): Promise<T> {
  if (!HESTIA_ANON_KEY) {
    throw new HestiaError(
      'Chiave anon di Hestia non configurata nella build (VITE_HESTIA_ANON_KEY). Usa il token demo o un token macchina.',
      0,
      false,
    );
  }
  const headers = new Headers({
    apikey: HESTIA_ANON_KEY,
    'Content-Type': 'application/json',
  });
  if (opts.accessToken) {
    headers.set('Authorization', `Bearer ${opts.accessToken}`);
  }

  let res: Response;
  try {
    res = await fetch(`${HESTIA_BASE}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new HestiaError(
      'Impossibile contattare Hestia dal browser (CORS non ancora abilitato su cancello.hestia.metisnet.dev o rete assente).',
      0,
      true,
    );
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error_code?: string;
      error_description?: string;
      msg?: string;
      message?: string;
    };
    // Access token scaduto o non valido (dopo un'ora): Hestia risponde 401 senza codice, GoTrue 403 `bad_jwt`. Si
    // rinnova col refresh token e si riprova una volta.
    const badJwt = res.status === 401 || data.error_code === 'bad_jwt';
    if (badJwt && opts.accessToken && !opts.retried && tokenRenewer) {
      const fresh = await tokenRenewer(opts.accessToken);
      if (fresh) return hestiaFetch<T>(path, { ...opts, accessToken: fresh, retried: true });
    }
    throw new HestiaError(
      data.error_description || data.msg || data.message || `Errore Hestia (${res.status})`,
      res.status,
      false,
      data.error_code ?? null,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const hestiaSignIn = (email: string, password: string) =>
  hestiaFetch<HestiaSession>('/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });

export const hestiaRefresh = (refreshToken: string) =>
  hestiaFetch<HestiaSession>('/token?grant_type=refresh_token', {
    method: 'POST',
    body: { refresh_token: refreshToken },
  });

export const hestiaGetUser = (accessToken: string) =>
  hestiaFetch<HestiaUser>('/user', { accessToken });

/** `clearTemporary` toglie `user_metadata.temporary_password` (primo accesso con la password provvisoria). */
export const hestiaUpdatePassword = (accessToken: string, password: string, clearTemporary = false) =>
  hestiaFetch<HestiaUser>('/user', {
    method: 'PUT',
    accessToken,
    body: clearTemporary ? { password, data: { temporary_password: null } } : { password },
  });

export const hestiaEnrollTotp = (accessToken: string, friendlyName = 'Cancello TOTP') =>
  hestiaFetch<HestiaEnrollTotpResponse>('/factors', {
    method: 'POST',
    accessToken,
    body: { factor_type: 'totp', friendly_name: friendlyName },
  });

/**
 * Iscrizione che non si scontra con un'iscrizione abbandonata: Hestia tiene i fattori non verificati e vuole nomi
 * unici per utente (422 `mfa_factor_name_conflict`). Toglie i TOTP non verificati che conosce e, se il nome è
 * comunque preso (fattori non ancora elencati nell'utente), riprova una volta con data e ora nel nome.
 */
export async function hestiaEnrollTotpFresh(
  accessToken: string,
  friendlyName: string,
  knownFactors: HestiaFactor[],
  now = new Date(),
): Promise<HestiaEnrollTotpResponse> {
  for (const f of knownFactors) {
    if (f.factor_type === 'totp' && f.status !== 'verified') {
      await hestiaUnenrollFactor(accessToken, f.id).catch(() => undefined);
    }
  }
  try {
    return await hestiaEnrollTotp(accessToken, friendlyName);
  } catch (err) {
    if (!(err instanceof HestiaError && err.code === 'mfa_factor_name_conflict')) throw err;
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    return hestiaEnrollTotp(accessToken, `${friendlyName} · ${stamp}`);
  }
}

export const hestiaChallengeFactor = (accessToken: string, factorId: string) =>
  hestiaFetch<{ id: string; expires_at: number }>(`/factors/${encodeURIComponent(factorId)}/challenge`, {
    method: 'POST',
    accessToken,
  });

export const hestiaVerifyFactor = (
  accessToken: string,
  factorId: string,
  challengeId: string,
  code: string,
) =>
  hestiaFetch<HestiaSession>(`/factors/${encodeURIComponent(factorId)}/verify`, {
    method: 'POST',
    accessToken,
    body: { challenge_id: challengeId, code },
  });

export const hestiaUnenrollFactor = (accessToken: string, factorId: string) =>
  hestiaFetch<void>(`/factors/${encodeURIComponent(factorId)}`, {
    method: 'DELETE',
    accessToken,
  });

// --- Utenti del progetto (Hestia H132): solo admin del progetto (`app_metadata.role = "admin"`) con sessione aal2 ---

export const hestiaAdminListUsers = (accessToken: string, page = 1, perPage = 200) =>
  hestiaFetch<{ users: HestiaUser[] }>(`/project-admin/users?page=${page}&per_page=${perPage}`, { accessToken });

/** Utente già confermato con `user_metadata.temporary_password = true`; 422 `email_exists` o password debole. */
export const hestiaAdminCreateUser = (accessToken: string, email: string, password: string) =>
  hestiaFetch<HestiaUser>('/project-admin/users', { method: 'POST', accessToken, body: { email, password } });

/** `true` blocca a tempo indeterminato e chiude le sessioni; gli admin di Hestia non si bloccano da qui. */
export const hestiaAdminSetBanned = (accessToken: string, userId: string, banned: boolean) =>
  hestiaFetch<HestiaUser>(`/project-admin/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    accessToken,
    body: { banned },
  });

/**
 * Hestia oggi scrive il blocco a tempo indeterminato come `"infinity"` (timestamptz di Postgres), non RFC 3339
 * (richiesta hestia 2026-12-13-cancello-parita-auth-gotrue): un valore presente ma non leggibile vale «bloccato»,
 * altrimenti un account bloccato sembrerebbe attivo.
 */
export function isHestiaUserBanned(u: HestiaUser, nowMs = Date.now()): boolean {
  const raw = u.banned_until?.trim();
  if (!raw) return false;
  if (/^-infinity$/i.test(raw)) return false;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) || ms > nowMs;
}

/** Password provvisoria: 20 caratteri senza ambigui (0/O, 1/l/I), dal generatore crittografico del browser. */
export function generateTemporaryPassword(length = 20): string {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const limit = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out += alphabet[b % alphabet.length];
    }
  }
  return out;
}
