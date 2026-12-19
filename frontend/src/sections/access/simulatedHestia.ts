// Utenti Hestia della demo generati dalle risposte vere (hestia-registrate.json, da scripts/contratto-hestia.mjs
// --registra), non scritti a mano: hanno solo le chiavi e i formati che Hestia manda davvero, così la demo non
// nasconde le differenze fra ciò che il client si aspetta e ciò che riceve (docs/contratto-hestia-2026-12-13.md).
// Senza dipendenze di Vite: lo importa anche scripts/demo-conforme.test.mjs.
import type { HestiaUser } from '../../core/api/hestia';

export interface HestiaRecordings {
  /** Admin del progetto con TOTP verificato, com'è nell'elenco `GET /project-admin/users`. */
  utente: HestiaUser;
  /** Creato da un admin (`POST /project-admin/users`), con la password provvisoria. */
  utente_provvisorio: HestiaUser;
  /** Dopo `PUT /project-admin/users/{id}` con `banned: true`. */
  utente_bloccato: HestiaUser;
}

type RecordedUser = HestiaUser & { identities?: unknown[] };

export interface SimulatedUserSpec {
  id: string;
  email: string;
  createdAt: number;
  lastSignInAt: number | null;
  admin?: boolean;
  temporaryPassword?: boolean;
  banned?: boolean;
  totp?: boolean;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString();

/** Parte dall'utente registrato e cambia solo i valori: una chiave che Hestia non manda non compare. */
export function simulateHestiaUser(rec: HestiaRecordings, spec: SimulatedUserSpec): HestiaUser {
  const base: RecordedUser = spec.temporaryPassword ? rec.utente_provvisorio : rec.utente;
  const u: RecordedUser = structuredClone(base);
  u.id = spec.id;
  u.email = spec.email;
  u.created_at = iso(spec.createdAt);
  // Le identità registrate sono dell'utente del banco: nella demo restano vuote (la PWA non le legge).
  if (Array.isArray(base.identities)) u.identities = [];
  if ('last_sign_in_at' in base) u.last_sign_in_at = spec.lastSignInAt === null ? null : iso(spec.lastSignInAt);
  u.app_metadata = spec.admin ? { ...rec.utente.app_metadata } : { ...rec.utente_provvisorio.app_metadata };
  if (!spec.temporaryPassword) u.user_metadata = { ...rec.utente.user_metadata };
  if ('banned_until' in base) u.banned_until = spec.banned ? rec.utente_bloccato.banned_until : base.banned_until;
  if (base.factors || rec.utente.factors) {
    u.factors = spec.totp ? structuredClone(rec.utente.factors ?? []) : [];
    for (const f of u.factors) f.id = `${spec.id.slice(0, 8)}-${f.id.slice(9)}`;
  }
  return u;
}

/** Blocco e sblocco simulati, col valore che Hestia scrive davvero. */
export function simulateBan(rec: HestiaRecordings, u: HestiaUser, banned: boolean): HestiaUser {
  return { ...u, banned_until: banned ? rec.utente_bloccato.banned_until : null };
}

export function buildSimulatedHestiaUsers(rec: HestiaRecordings, nowSec: number, adminSub: string): HestiaUser[] {
  const d = 86_400;
  return [
    { id: adminSub, email: 'admin@example.com', createdAt: nowSec - 30 * d, lastSignInAt: nowSec - 180, admin: true, totp: true },
    { id: '4f8d2c1e-7a91-4d3b-9e12-104c8a29b001', email: 'mario@example.com', createdAt: nowSec - 2 * d, lastSignInAt: null, temporaryPassword: true },
    { id: '9c310a77-2b54-48c2-8f19-77d42e00581a', email: 'monitor.casa@example.com', createdAt: nowSec - 18 * d, lastSignInAt: nowSec - 5 * d, banned: true },
    { id: 'b2e47f09-51d0-4a8e-91c3-882a10f9d440', email: 'ospite@example.com', createdAt: nowSec - 6 * 3600, lastSignInAt: null, temporaryPassword: true },
  ].map((spec) => simulateHestiaUser(rec, spec));
}
