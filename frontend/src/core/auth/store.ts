import { computed, signal } from '@preact/signals';
import { ApiError, getMe, putMember } from '../api/client';
import {
  generateTemporaryPassword,
  hestiaAdminCreateUser,
  hestiaChallengeFactor,
  hestiaGetUser,
  hestiaRefresh,
  hestiaSignIn,
  hestiaVerifyFactor,
  setHestiaTokenRenewer,
  type HestiaFactor,
  type HestiaUser,
} from '../api/hestia';
import type { Role, Schemas } from '../api/types';
import { decodeJwtClaims, freshAuthAt, isProjectAdminClaim } from './jwt';
import { getMockScenario } from '../mock/scenarios';
import {
  authMode,
  authRefreshToken,
  authToken,
  DEMO_TOKEN,
  hasExplicitLogout,
  markExplicitLogout,
  onUnauthorized,
  persistSession,
} from './token';

export type AuthStatus =
  | 'booting'
  | 'authenticated'
  | 'unauthenticated'
  | 'no_role'
  | 'expired';

export const authMe = signal<Schemas['Me'] | null>(null);
export const authStatus = signal<AuthStatus>('booting');
export const authError = signal<string | null>(null);
export const hestiaFactors = signal<HestiaFactor[]>([]);
/** Utente Hestia della sessione (`GET /auth/v1/user`), `null` fuori dalla modalità hestia. */
export const hestiaUser = signal<HestiaUser | null>(null);

/** Primo accesso con la password provvisoria data da un admin: l'app deve farla cambiare prima di tutto il resto. */
export const mustChangePassword = computed(
  () => authMode.value === 'hestia' && hestiaUser.value?.user_metadata?.temporary_password === true,
);

export function loadHestiaUser(): void {
  if (authMode.value !== 'hestia' || !authToken.value) return;
  hestiaGetUser(authToken.value)
    .then((u) => {
      hestiaUser.value = u;
      hestiaFactors.value = u.factors || [];
    })
    .catch(() => {
      // Hestia irraggiungibile: restano i dati della sessione
    });
}
export const authClockSec = signal<number>(Math.floor(Date.now() / 1000));

const ROLE_WEIGHT: Record<Role, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
};

export const currentRole = computed<Role | null>(() => {
  const role = authMe.value?.role;
  if (role === 'viewer' || role === 'operator' || role === 'admin') return role;
  return null;
});

export const isViewer = computed(() => {
  const r = currentRole.value;
  return r !== null && ROLE_WEIGHT[r] >= 1;
});

export const isOperator = computed(() => {
  const r = currentRole.value;
  return r !== null && ROLE_WEIGHT[r] >= 2;
});

export const isAdmin = computed(() => currentRole.value === 'admin');

export const hasAal2 = computed(() => authMe.value?.aal === 'aal2');

/** Attestazioni del JWT della sessione Hestia (`null` con demo o token macchina). */
export const hestiaClaims = computed(() =>
  authMode.value === 'hestia' && authToken.value ? decodeJwtClaims(authToken.value) : null,
);

/** Admin del progetto per Hestia: dal claim `app_metadata.role` del JWT, come lo controlla Hestia. */
export const isHestiaSessionAdmin = computed(() => isProjectAdminClaim(hestiaClaims.value));

/**
 * Età dell'ultimo accesso fatto dalla persona. Con Hestia viene da `amr[].timestamp` (password, TOTP, passkey), come
 * in mpptd: `iat` si rinnova a ogni refresh e farebbe passare per recente una sessione vecchia di ore.
 */
export const authAgeSeconds = computed<number | null>(() => {
  const at = authMode.value === 'hestia' ? freshAuthAt(hestiaClaims.value) : authMe.value?.iat;
  if (typeof at !== 'number') return null;
  return Math.max(0, authClockSec.value - at);
});

export const isRecentAuth = computed(() => {
  const age = authAgeSeconds.value;
  if (age === null) return false;
  return age <= 300;
});

export function hasRequiredRole(required: string): boolean {
  const r = currentRole.value;
  if (!r) return false;
  const reqWeight = ROLE_WEIGHT[required as Role] ?? 99;
  return ROLE_WEIGHT[r] >= reqWeight;
}

onUnauthorized(() => {
  if (authMode.value === 'hestia' && authRefreshToken.value) {
    void refreshHestiaSession();
    return;
  }
  authStatus.value = 'expired';
  authMe.value = null;
});

export async function refreshIdentity(): Promise<boolean> {
  if (!authToken.value) {
    authStatus.value = 'unauthenticated';
    authMe.value = null;
    return false;
  }

  const scenario = getMockScenario();
  if (scenario === 'admin') {
    authMe.value = {
      kind: 'user',
      sub: 'demo-admin',
      name: 'Amministratore (sim)',
      role: 'admin',
      aal: 'aal2',
      iat: Math.floor(Date.now() / 1000),
    };
    authStatus.value = 'authenticated';
    authError.value = null;
    return true;
  }

  try {
    const me = await getMe();
    authMe.value = me;
    authError.value = null;
    authClockSec.value = Math.floor(Date.now() / 1000);
    loadHestiaUser();
    if (!me.role) {
      authStatus.value = 'no_role';
      return false;
    }
    authStatus.value = 'authenticated';
    return true;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        authStatus.value = 'expired';
        authMe.value = null;
        return false;
      }
      if (err.status === 403 && err.code === 'no_role') {
        authStatus.value = 'no_role';
        return false;
      }
      authError.value = err.detail;
    } else {
      authError.value = 'Impossibile verificare la sessione';
    }
    // Se rete giù ma abbiamo un token, non buttiamo via l'app per l'offline cache
    if (authToken.value) {
      authStatus.value = 'authenticated';
      return true;
    }
    return false;
  }
}

export async function bootAuth(): Promise<void> {
  authStatus.value = 'booting';
  const scenario = getMockScenario();

  if (!authToken.value && (import.meta.env.DEV || scenario !== null) && !hasExplicitLogout()) {
    persistSession(DEMO_TOKEN, 'demo');
  }

  if (!authToken.value) {
    authStatus.value = 'unauthenticated';
    return;
  }

  await refreshIdentity();
}

export async function loginWithDemo(): Promise<boolean> {
  authError.value = null;
  persistSession(DEMO_TOKEN, 'demo');
  return refreshIdentity();
}

export async function loginWithToken(token: string): Promise<boolean> {
  const clean = token.trim();
  if (!clean) {
    authError.value = 'Inserisci un token valido';
    return false;
  }
  authError.value = null;
  persistSession(clean, clean === DEMO_TOKEN ? 'demo' : 'token');
  return refreshIdentity();
}

export async function loginWithHestia(email: string, password: string): Promise<boolean> {
  authError.value = null;
  try {
    const session = await hestiaSignIn(email.trim(), password);
    persistSession(session.access_token, 'hestia', session.refresh_token);
    if (session.user) {
      hestiaUser.value = session.user;
      hestiaFactors.value = session.user.factors || [];
    }
    return refreshIdentity();
  } catch (err) {
    authError.value = err instanceof Error ? err.message : 'Accesso Hestia non riuscito';
    return false;
  }
}

export async function upgradeToAal2(factorId: string, code: string): Promise<boolean> {
  const token = authToken.value;
  if (!token) return false;
  authError.value = null;
  try {
    const challenge = await hestiaChallengeFactor(token, factorId);
    const session = await hestiaVerifyFactor(token, factorId, challenge.id, code.trim());
    persistSession(session.access_token, 'hestia', session.refresh_token);
    return refreshIdentity();
  } catch (err) {
    authError.value = err instanceof Error ? err.message : 'Codice TOTP non valido';
    return false;
  }
}

let renewing: Promise<string | null> | null = null;

/**
 * Rinnova l'access token col refresh token, una volta sola anche con più richieste rifiutate insieme (Hestia ruota il
 * refresh token: riusarlo chiuderebbe la sessione). Se il token rifiutato è già stato sostituito, restituisce il nuovo.
 */
export function renewHestiaToken(stale: string | null): Promise<string | null> {
  if (authToken.value && stale !== null && authToken.value !== stale) return Promise.resolve(authToken.value);
  renewing ??= (async () => {
    const refresh = authRefreshToken.value;
    if (authMode.value !== 'hestia' || !refresh) return null;
    try {
      const session = await hestiaRefresh(refresh);
      persistSession(session.access_token, 'hestia', session.refresh_token);
      return session.access_token;
    } catch {
      return null;
    }
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}

setHestiaTokenRenewer(async (stale) => {
  const fresh = await renewHestiaToken(stale);
  if (!fresh) {
    authStatus.value = 'expired';
    authMe.value = null;
  }
  return fresh;
});

export async function refreshHestiaSession(): Promise<boolean> {
  if (!(await renewHestiaToken(null))) {
    authStatus.value = 'expired';
    authMe.value = null;
    return false;
  }
  return refreshIdentity();
}

export function logout(): void {
  markExplicitLogout();
  persistSession(null, 'none', null);
  authMe.value = null;
  hestiaFactors.value = [];
  hestiaUser.value = null;
  authError.value = null;
  authStatus.value = 'unauthenticated';
}

export interface CreatedProjectUser {
  user: HestiaUser;
  /** Da mostrare una sola volta all'admin: Hestia non la restituisce più. */
  temporaryPassword: string;
  /** Errore nell'assegnare il ruolo in mpptd dopo la creazione dell'account: si riprova con `putMember`. */
  memberError: string | null;
}

/**
 * Crea l'account Hestia del progetto (già confermato, password provvisoria generata qui) e gli assegna
 * il ruolo in mpptd. Serve un admin con sessione aal2 (Hestia) e ruolo admin (mpptd).
 */
export async function createProjectUser(
  email: string,
  role: Role,
  label: string | null,
): Promise<CreatedProjectUser> {
  const token = authToken.value;
  if (authMode.value !== 'hestia' || !token) {
    throw new Error('Serve un accesso con account Hestia per creare utenti.');
  }
  const temporaryPassword = generateTemporaryPassword();
  const user = await hestiaAdminCreateUser(token, email.trim(), temporaryPassword);
  let memberError: string | null = null;
  try {
    await putMember({ sub: user.id, role, label: label?.trim() || email.trim() });
  } catch (err) {
    memberError = err instanceof Error ? err.message : 'Ruolo non assegnato';
  }
  return { user, temporaryPassword, memberError };
}

export { authMode, authToken };
