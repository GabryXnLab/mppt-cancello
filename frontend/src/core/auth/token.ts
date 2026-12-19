import { signal } from '@preact/signals';

export type AuthMode = 'demo' | 'hestia' | 'token' | 'none';

export const DEMO_TOKEN = 'mppt_demo-solo-dimostrazione';

const STORAGE_TOKEN = 'mppt_auth_token';
const STORAGE_REFRESH = 'mppt_auth_refresh';
const STORAGE_MODE = 'mppt_auth_mode';
const STORAGE_LOGGED_OUT = 'mppt_logged_out';

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Archiviazione bloccata (navigazione privata o quota piena)
  }
}

export const authToken = signal<string | null>(readStorage(STORAGE_TOKEN));
export const authRefreshToken = signal<string | null>(readStorage(STORAGE_REFRESH));
export const authMode = signal<AuthMode>((readStorage(STORAGE_MODE) as AuthMode) || 'none');

let unauthorizedListeners: Array<() => void> = [];

export function onUnauthorized(cb: () => void): () => void {
  unauthorizedListeners.push(cb);
  return () => {
    unauthorizedListeners = unauthorizedListeners.filter((fn) => fn !== cb);
  };
}

export function emitUnauthorized(): void {
  for (const cb of unauthorizedListeners) {
    cb();
  }
}

export function persistSession(token: string | null, mode: AuthMode, refresh: string | null = null): void {
  authToken.value = token;
  authMode.value = mode;
  authRefreshToken.value = refresh;
  writeStorage(STORAGE_TOKEN, token);
  writeStorage(STORAGE_MODE, mode);
  writeStorage(STORAGE_REFRESH, refresh);
  if (token) {
    writeStorage(STORAGE_LOGGED_OUT, null);
  }
}

export function markExplicitLogout(): void {
  writeStorage(STORAGE_LOGGED_OUT, '1');
}

export function hasExplicitLogout(): boolean {
  return readStorage(STORAGE_LOGGED_OUT) === '1';
}
