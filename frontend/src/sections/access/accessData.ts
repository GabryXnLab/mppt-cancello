import { HestiaError, isHestiaUserBanned, type HestiaUser } from '@/core/api/hestia';
import type { Role, Schemas } from '@/core/api/types';
import { fmtDateTime } from '@/core/format';
import registrate from './hestia-registrate.json';
import { buildSimulatedHestiaUsers as buildFromRecordings, type HestiaRecordings } from './simulatedHestia';

export const APP_PUBLIC_URL = 'https://cancello.metisnet.dev';

export type TokenRole = 'viewer' | 'operator';

export type TokenLifecycle = 'active' | 'expiring' | 'expired' | 'never';

export interface RoleMeta {
  id: Role;
  label: string;
  short: string;
  scope: string;
  colorVar: string;
  dimVar: string;
}

export const ROLE_META: Record<Role, RoleMeta> = {
  viewer: {
    id: 'viewer',
    label: 'Viewer',
    short: 'V',
    scope: 'Sola lettura di telemetria, storico, avvisi e registro',
    colorVar: 'var(--energy-absorb)',
    dimVar: 'var(--energy-absorb-dim)',
  },
  operator: {
    id: 'operator',
    label: 'Operator',
    short: 'O',
    scope: 'Lettura + comandi safe/caution e regole di sola notifica',
    colorVar: 'var(--energy-solar)',
    dimVar: 'var(--energy-solar-dim)',
  },
  admin: {
    id: 'admin',
    label: 'Admin',
    short: 'A',
    scope: 'Controllo completo: scritture, profili, sito, membri e token',
    colorVar: 'var(--risk-danger)',
    dimVar: 'var(--risk-danger-dim)',
  },
};

export const ROLE_ORDER: Role[] = ['viewer', 'operator', 'admin'];
export const TOKEN_ROLES: TokenRole[] = ['viewer', 'operator'];

export interface TtlPreset {
  id: string;
  label: string;
  days: number | null;
  hint: string;
}

export const TTL_PRESETS: TtlPreset[] = [
  { id: '30d', label: '30 giorni', days: 30, hint: 'Integrazioni brevi' },
  { id: '90d', label: '90 giorni', days: 90, hint: 'Ciclo trimestrale' },
  { id: '365d', label: '365 giorni', days: 365, hint: 'Annuale' },
  { id: 'never', label: 'Nessuna scadenza', days: null, hint: 'Tetto server: 366 g' },
];

export interface RevealedToken {
  id: number;
  name: string;
  role: string;
  expires_at: number | null;
  token: string;
  copied: boolean;
}

export interface CreatedUserHandover {
  user: HestiaUser;
  email: string;
  role: Role;
  label: string | null;
  /** Mostrata una sola volta: mai persistita in storage, URL o log. */
  temporaryPassword: string;
  memberError: string | null;
  copied: boolean;
  roleAssignedAfterRetry?: boolean;
}

export interface HestiaErrorFeedback {
  title: string;
  detail: string;
  code: string | null;
  needsTotp: boolean;
  isNetwork: boolean;
}

export function isHestiaProjectAdmin(u: HestiaUser): boolean {
  return u.app_metadata?.role === 'admin';
}

export function hasTemporaryPassword(u: HestiaUser): boolean {
  return u.user_metadata?.temporary_password === true;
}

export function hasVerifiedTotp(u: HestiaUser): boolean {
  return Boolean(u.factors?.some((f) => f.factor_type === 'totp' && f.status === 'verified'));
}

export function fmtIsoDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  return fmtDateTime(Math.floor(ms / 1000));
}

export function buildHandoverMessage(email: string, temporaryPassword: string, role: Role): string {
  return [
    'Accesso Cancello Solare',
    `Indirizzo: ${APP_PUBLIC_URL}`,
    `Email: ${email}`,
    `Password provvisoria: ${temporaryPassword}`,
    `Ruolo assegnato: ${ROLE_META[role].label}`,
    'Al primo accesso l’app ti chiederà di scegliere la tua password personale.',
  ].join('\n');
}

export function describeHestiaError(
  err: unknown,
  context: 'create' | 'list' | 'ban',
): HestiaErrorFeedback {
  if (err instanceof HestiaError) {
    if (err.isCorsOrNetwork) {
      return {
        title: 'Hestia non raggiungibile (rete o CORS)',
        detail:
          'Impossibile contattare cancello.hestia.metisnet.dev dal browser. Controlla la connessione o la configurazione CORS del server.',
        code: err.code,
        needsTotp: false,
        isNetwork: true,
      };
    }

    switch (err.code) {
      case 'email_exists':
        return {
          title: 'Email già registrata',
          detail:
            'Esiste già un account Hestia con questo indirizzo email. Cercalo nella rubrica qui sotto per assegnargli o aggiornare il ruolo.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'insufficient_aal':
        return {
          title: 'Verifica TOTP (aal2) richiesta',
          detail:
            'Questa operazione su Hestia richiede una sessione confermata con codice TOTP (aal2). Completa la verifica nella sezione Accesso e poi riprova.',
          code: err.code,
          needsTotp: true,
          isNetwork: false,
        };
      case 'not_admin':
        return {
          title: 'Account non admin su Hestia',
          detail:
            'Il tuo account ha ruolo admin su mpptd ma non ha il privilegio admin del progetto su Hestia. Serve un amministratore Hestia.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'weak_password':
        return {
          title: 'Password provvisoria rifiutata da Hestia',
          detail:
            'Hestia ha giudicato debole la password generata: riprova, ne verrà generata un’altra.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'user_not_found':
        return {
          title: 'Account non trovato su Hestia',
          detail:
            'L’account non esiste più nel progetto: aggiorna l’elenco per allinearlo allo stato di Hestia.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'validation_failed':
        return {
          title: 'Dati non accettati da Hestia',
          detail: 'Verifica il formato dell’email e riprova.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'target_is_admin':
        return {
          title: 'Admin Hestia protetto',
          detail: 'Gli amministratori Hestia del progetto non possono essere bloccati dalla web app.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      case 'cannot_modify_self':
        return {
          title: 'Operazione non consentita su te stesso',
          detail: 'Non puoi bloccare o sbloccare l’account con cui sei attualmente autenticato.',
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
      default:
        return {
          title:
            context === 'create'
              ? 'Creazione account non riuscita'
              : context === 'ban'
                ? 'Aggiornamento stato account non riuscito'
                : 'Elenco account Hestia non disponibile',
          detail: err.message || `Errore Hestia (${err.status || 'sconosciuto'}).`,
          code: err.code,
          needsTotp: false,
          isNetwork: false,
        };
    }
  }

  return {
    title:
      context === 'create'
        ? 'Creazione account non riuscita'
        : context === 'ban'
          ? 'Aggiornamento account non riuscito'
          : 'Errore lettura account Hestia',
    detail: err instanceof Error ? err.message : 'Richiesta verso Hestia non riuscita.',
    code: null,
    needsTotp: false,
    isNetwork: false,
  };
}

export interface UnifiedIdentity {
  id: string;
  member: Schemas['Member'] | null;
  hestiaUser: HestiaUser | null;
  role: Role | null;
  banned: boolean;
  tempPassword: boolean;
  isHestiaAdmin: boolean;
  hasTotp: boolean;
  /** Account Hestia presente nel progetto ma senza alcun ruolo assegnato in mpptd. */
  noRole: boolean;
  /** Ruolo presente in mpptd ma account Hestia attualmente bloccato. */
  bannedWithRole: boolean;
}

const ROLE_SORT_WEIGHT: Record<Role, number> = {
  admin: 1,
  operator: 2,
  viewer: 3,
};

/**
 * Incrocia i membri di mpptd (`GET /members`) con gli account Hestia del progetto
 * (`GET /project-admin/users`) tramite `member.sub === user.id`.
 */
export function mergeIdentities(
  members: Schemas['Member'][],
  hestiaUsers: HestiaUser[],
  nowMs = Date.now(),
): UnifiedIdentity[] {
  const memberBySub = new Map<string, Schemas['Member']>();
  for (const m of members) {
    memberBySub.set(m.sub, m);
  }
  const userById = new Map<string, HestiaUser>();
  for (const u of hestiaUsers) {
    userById.set(u.id, u);
  }

  const allIds = new Set<string>([...memberBySub.keys(), ...userById.keys()]);
  const rows: UnifiedIdentity[] = [];

  for (const id of allIds) {
    const member = memberBySub.get(id) ?? null;
    const hestiaUser = userById.get(id) ?? null;
    const role = member ? normalizeRole(member.role) : null;
    const banned = hestiaUser ? isHestiaUserBanned(hestiaUser, nowMs) : false;
    const tempPassword = hestiaUser ? hasTemporaryPassword(hestiaUser) : false;
    const isHestiaAdmin = hestiaUser ? isHestiaProjectAdmin(hestiaUser) : false;
    const hasTotp = hestiaUser ? hasVerifiedTotp(hestiaUser) : false;
    const noRole = Boolean(hestiaUser && !member);
    const bannedWithRole = Boolean(member && banned);

    rows.push({
      id,
      member,
      hestiaUser,
      role,
      banned,
      tempPassword,
      isHestiaAdmin,
      hasTotp,
      noRole,
      bannedWithRole,
    });
  }

  const priority = (r: UnifiedIdentity): number => {
    if (r.bannedWithRole) return 0;
    if (r.noRole && !r.banned) return 1;
    if (r.role) return 1 + ROLE_SORT_WEIGHT[r.role];
    return 6;
  };

  rows.sort((a, b) => {
    const pa = priority(a);
    const pb = priority(b);
    if (pa !== pb) return pa - pb;
    const nameA = (a.member?.label || a.hestiaUser?.email || a.id).toLowerCase();
    const nameB = (b.member?.label || b.hestiaUser?.email || b.id).toLowerCase();
    return nameA.localeCompare(nameB, 'it');
  });

  return rows;
}

export function normalizeRole(raw: string | null | undefined): Role {
  if (raw === 'admin' || raw === 'operator' || raw === 'viewer') return raw;
  return 'viewer';
}

export function getTokenLifecycle(
  expiresAt: number | null | undefined,
  nowSec: number,
): TokenLifecycle {
  if (expiresAt == null) return 'never';
  const remaining = expiresAt - nowSec;
  if (remaining <= 0) return 'expired';
  if (remaining <= 7 * 86_400) return 'expiring';
  return 'active';
}

export function fmtRemaining(expiresAt: number | null | undefined, nowSec: number): string {
  if (expiresAt == null) return 'Senza scadenza';
  const diff = expiresAt - nowSec;
  if (diff <= 0) {
    const past = Math.abs(diff);
    if (past < 3600) return `scaduto da ${Math.max(1, Math.floor(past / 60))} min`;
    if (past < 86_400) return `scaduto da ${Math.floor(past / 3600)} h`;
    return `scaduto da ${Math.floor(past / 86_400)} g`;
  }
  if (diff < 3600) return `scade tra ${Math.max(1, Math.floor(diff / 60))} min`;
  if (diff < 86_400) return `scade tra ${Math.floor(diff / 3600)} h`;
  const days = Math.floor(diff / 86_400);
  return `residui ${days} g`;
}

export function fmtExpiryFull(expiresAt: number | null | undefined, nowSec: number): string {
  if (expiresAt == null) return 'Nessuna scadenza';
  return `${fmtDateTime(expiresAt)} (${fmtRemaining(expiresAt, nowSec)})`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback per contesti non-HTTPS o permessi restrittivi
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}

export const SIMULATED_CONFIG_ADMIN_SUB = 'demo-admin';

export function buildSimulatedMembers(nowSec: number): Schemas['Member'][] {
  return [
    {
      sub: SIMULATED_CONFIG_ADMIN_SUB,
      role: 'admin',
      label: 'Admin (Config server)',
      added_by: 'config',
      added_at: nowSec - 28 * 86_400,
    },
    {
      sub: '4f8d2c1e-7a91-4d3b-9e12-104c8a29b001',
      role: 'operator',
      label: 'Manutenzione cancello',
      added_by: SIMULATED_CONFIG_ADMIN_SUB,
      added_at: nowSec - 14 * 86_400,
    },
    {
      sub: '9c310a77-2b54-48c2-8f19-77d42e00581a',
      role: 'viewer',
      label: 'Monitoraggio casa',
      added_by: SIMULATED_CONFIG_ADMIN_SUB,
      added_at: nowSec - 4 * 86_400,
    },
  ];
}

export function buildSimulatedTokens(nowSec: number): Schemas['TokenInfo'][] {
  return [
    {
      id: 101,
      name: 'iris-gateway',
      role: 'operator',
      created_by: SIMULATED_CONFIG_ADMIN_SUB,
      created_at: nowSec - 22 * 86_400,
      expires_at: nowSec + 344 * 86_400,
      last_used: nowSec - 42,
    },
    {
      id: 102,
      name: 'grafana-telemetria',
      role: 'viewer',
      created_by: SIMULATED_CONFIG_ADMIN_SUB,
      created_at: nowSec - 86 * 86_400,
      expires_at: nowSec + 4 * 86_400,
      last_used: nowSec - 1860,
    },
    {
      id: 98,
      name: 'collaudo-estivo-vecchio',
      role: 'viewer',
      created_by: SIMULATED_CONFIG_ADMIN_SUB,
      created_at: nowSec - 120 * 86_400,
      expires_at: nowSec - 5 * 86_400,
      last_used: nowSec - 18 * 86_400,
    },
  ];
}

/** Dalle risposte registrate di Hestia (scripts/contratto-hestia.mjs --registra), mai scritte a mano. */
export const HESTIA_RECORDINGS = registrate as unknown as HestiaRecordings;

export function buildSimulatedHestiaUsers(nowSec: number): HestiaUser[] {
  return buildFromRecordings(HESTIA_RECORDINGS, nowSec, SIMULATED_CONFIG_ADMIN_SUB);
}

export function mintSimulatedTokenSecret(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `mppt_sim_${suffix}`;
}
