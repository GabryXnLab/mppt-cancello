// Attestazioni del JWT di Hestia lette nel browser, senza verificarne la firma: servono alla UI per mostrare ciò che
// mpptd e Hestia controlleranno davvero sullo stesso token (accesso recente, admin del progetto).

export interface HestiaAmr {
  method: string;
  timestamp: number;
}

export interface HestiaJwtClaims {
  sub?: string;
  iat?: number;
  aal?: string;
  amr?: HestiaAmr[];
  app_metadata?: Record<string, unknown>;
}

/** Metodi di `amr` che provano un accesso della persona; un refresh rinnova `iat` ma non questi `timestamp`. */
const FRESH_METHODS = ['password', 'totp', 'webauthn'];

export function decodeJwtClaims(token: string): HestiaJwtClaims | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return claims && typeof claims === 'object' ? (claims as HestiaJwtClaims) : null;
  } catch {
    return null;
  }
}

/** Ultimo accesso con password, TOTP o passkey (come `require_recent` di mpptd), in secondi; `null` se manca. */
export function freshAuthAt(claims: HestiaJwtClaims | null): number | null {
  const times = (Array.isArray(claims?.amr) ? claims.amr : [])
    .filter((m) => FRESH_METHODS.includes(m?.method) && typeof m.timestamp === 'number')
    .map((m) => m.timestamp);
  return times.length ? Math.max(...times) : null;
}

/** Admin del progetto per Hestia (`/project-admin/*`): lo decide `app_metadata.role` del JWT, non l'utente nel DB. */
export function isProjectAdminClaim(claims: HestiaJwtClaims | null): boolean {
  return claims?.app_metadata?.role === 'admin';
}
