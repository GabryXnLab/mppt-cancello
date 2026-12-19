import { useCallback, useEffect, useState } from 'preact/hooks';
import {
  ApiError,
  createToken,
  deleteToken,
  getMembers,
  getTokens,
  putMember,
} from '@/core/api/client';
import {
  HestiaError,
  generateTemporaryPassword,
  hestiaAdminListUsers,
  hestiaAdminSetBanned,
  isHestiaConfigured,
  type HestiaUser,
} from '@/core/api/hestia';
import type { Role, Schemas } from '@/core/api/types';
import {
  authMe,
  authMode,
  authToken,
  createProjectUser,
  hasAal2,
  isAdmin,
} from '@/core/auth/store';
import { DEMO_TOKEN } from '@/core/auth/token';
import { getMockScenario } from '@/core/mock/scenarios';
import { appState, isStale, nowSec } from '@/core/state/store';
import { AccessGuard } from './AccessGuard';
import {
  SIMULATED_CONFIG_ADMIN_SUB,
  buildSimulatedHestiaUsers,
  HESTIA_RECORDINGS,
  buildSimulatedMembers,
  buildSimulatedTokens,
  describeHestiaError,
  getTokenLifecycle,
  isHestiaProjectAdmin,
  mergeIdentities,
  mintSimulatedTokenSecret,
  type CreatedUserHandover,
  type HestiaErrorFeedback,
  type RevealedToken,
  type TokenRole,
} from './accessData';
import styles from './AccessSection.module.css';
import { MembersRegistry, type HestiaDirectoryStatus } from './MembersRegistry';
import { ProjectUserCreator } from './ProjectUserCreator';
import { simulateBan, simulateHestiaUser } from './simulatedHestia';
import { TokenVault } from './TokenVault';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LoadErrorState {
  status?: number;
  title: string;
  detail: string;
}

export default function AccessSection() {
  const admin = isAdmin.value;
  const aal2 = hasAal2.value;
  const mode = authMode.value;
  const scenario = getMockScenario();
  const stale = isStale.value;
  const now = nowSec.value;
  const me = authMe.value;

  const [loadStatus, setLoadStatus] = useState<LoadStatus>(admin ? 'loading' : 'idle');
  const [loadError, setLoadError] = useState<LoadErrorState | null>(null);
  const [simMode, setSimMode] = useState(false);

  const [members, setMembers] = useState<Schemas['Member'][]>([]);
  const [hestiaUsers, setHestiaUsers] = useState<HestiaUser[]>([]);
  const [hestiaListStatus, setHestiaListStatus] = useState<HestiaDirectoryStatus>('needs_hestia');
  const [hestiaListError, setHestiaListError] = useState<HestiaErrorFeedback | null>(null);
  const [handover, setHandover] = useState<CreatedUserHandover | null>(null);
  const [tokens, setTokens] = useState<Schemas['TokenInfo'][]>([]);
  const [revealed, setRevealed] = useState<RevealedToken | null>(null);

  const [immutableSubs, setImmutableSubs] = useState<Set<string>>(() => new Set());
  const [memberRowErrors, setMemberRowErrors] = useState<Record<string, string>>({});
  const [busySub, setBusySub] = useState<string | null>(null);

  const [busyTokenId, setBusyTokenId] = useState<number | null>(null);
  const [tokenRowErrors, setTokenRowErrors] = useState<Record<number, string>>({});

  const activateSimulatedAdmin = useCallback(() => {
    const ts = Math.floor(Date.now() / 1000);
    setSimMode(true);
    setMembers(buildSimulatedMembers(ts));
    setHestiaUsers(buildSimulatedHestiaUsers(ts));
    setHestiaListStatus('ready');
    setHestiaListError(null);
    setTokens(buildSimulatedTokens(ts));
    setImmutableSubs(new Set());
    setMemberRowErrors({});
    setTokenRowErrors({});
    setRevealed(null);
    setHandover(null);
    setLoadError(null);
    setLoadStatus('ready');
  }, []);

  const loadHestiaUsers = useCallback(async () => {
    if (authMode.value !== 'hestia') {
      setHestiaUsers([]);
      setHestiaListError(null);
      setHestiaListStatus('needs_hestia');
      return;
    }
    if (!isHestiaConfigured()) {
      setHestiaUsers([]);
      setHestiaListError(null);
      setHestiaListStatus('not_configured');
      return;
    }
    if (!hasAal2.value) {
      setHestiaUsers([]);
      setHestiaListError(null);
      setHestiaListStatus('needs_aal2');
      return;
    }
    const token = authToken.value;
    if (!token) {
      setHestiaUsers([]);
      setHestiaListStatus('needs_hestia');
      return;
    }

    setHestiaListStatus('loading');
    setHestiaListError(null);
    try {
      const res = await hestiaAdminListUsers(token);
      setHestiaUsers(res.users || []);
      setHestiaListStatus('ready');
    } catch (err) {
      setHestiaListError(describeHestiaError(err, 'list'));
      setHestiaListStatus('error');
    }
  }, []);

  const loadData = useCallback(async () => {
    const activeScenario = getMockScenario();
    const currentlyAdmin = isAdmin.value;

    if (activeScenario === 'loading') {
      setLoadStatus('loading');
      return;
    }

    if (activeScenario === 'error') {
      setLoadError({
        status: 503,
        title: 'Servizio non raggiungibile',
        detail: 'Impossibile caricare il registro accessi dal backend del cancello.',
      });
      setLoadStatus('error');
      return;
    }

    // Guardia ruolo rigorosa: se non è admin non chiamiamo mai /members né /tokens (zero 403).
    if (!currentlyAdmin) {
      setSimMode(false);
      setMembers([]);
      setHestiaUsers([]);
      setTokens([]);
      setLoadError(null);
      setLoadStatus('idle');
      return;
    }

    // In ?__state=admin con token demo evitiamo 403 certi in console attivando subito il fallback.
    if (activeScenario === 'admin' && authToken.value === DEMO_TOKEN) {
      activateSimulatedAdmin();
      return;
    }

    setLoadStatus('loading');
    setLoadError(null);

    try {
      const [mRes, tRes] = await Promise.all([getMembers(), getTokens()]);
      setSimMode(false);
      setMembers(mRes.members || []);
      setTokens(tRes.tokens || []);
      setLoadStatus('ready');
      void loadHestiaUsers();
    } catch (err) {
      if (activeScenario === 'admin' && err instanceof ApiError && err.status === 403) {
        activateSimulatedAdmin();
        return;
      }

      if (err instanceof ApiError) {
        setLoadError({
          status: err.status,
          title: err.title,
          detail: err.detail,
        });
      } else {
        setLoadError({
          title: 'Errore di caricamento',
          detail: err instanceof Error ? err.message : 'Richiesta accessi non riuscita',
        });
      }
      setLoadStatus('error');
    }
  }, [activateSimulatedAdmin, loadHestiaUsers]);

  useEffect(() => {
    void loadData();
  }, [admin, aal2, mode, scenario, loadData]);

  const markImmutableSub = (sub: string) => {
    setImmutableSubs((prev) => {
      const next = new Set(prev);
      next.add(sub);
      return next;
    });
  };

  const handleCreateProjectUser = async (payload: {
    email: string;
    role: Role;
    label: string | null;
  }): Promise<void> => {
    if (simMode) {
      const lower = payload.email.trim().toLowerCase();
      if (hestiaUsers.some((u) => (u.email || '').toLowerCase() === lower)) {
        throw new HestiaError(
          'A user with this email address has already been registered',
          422,
          false,
          'email_exists',
        );
      }

      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `sim-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const temporaryPassword = generateTemporaryPassword();
      const simUser = simulateHestiaUser(HESTIA_RECORDINGS, {
        id,
        email: lower,
        createdAt: Math.floor(Date.now() / 1000),
        lastSignInAt: null,
        temporaryPassword: true,
      });
      const ts = Math.floor(Date.now() / 1000);
      const simulateMemberError = lower.startsWith('errore-ruolo@');

      setHestiaUsers((prev) => [simUser, ...prev]);
      if (!simulateMemberError) {
        setMembers((prev) => [
          ...prev,
          {
            sub: id,
            role: payload.role,
            label: payload.label || lower,
            added_by: me?.sub || SIMULATED_CONFIG_ADMIN_SUB,
            added_at: ts,
          },
        ]);
      }

      setHandover({
        user: simUser,
        email: lower,
        role: payload.role,
        label: payload.label,
        temporaryPassword,
        memberError: simulateMemberError
          ? 'Simulazione: mpptd non ha assegnato il ruolo (timeout locale)'
          : null,
        copied: false,
      });
      return;
    }

    const res = await createProjectUser(payload.email, payload.role, payload.label);
    setHestiaUsers((prev) => {
      const without = prev.filter((u) => u.id !== res.user.id);
      return [res.user, ...without];
    });
    if (!res.memberError) {
      try {
        const updated = await getMembers();
        setMembers(updated.members || []);
      } catch {
        // Il ruolo è già salvato su mpptd; la lista si aggiorna al prossimo sync.
      }
    }
    setHandover({
      user: res.user,
      email: res.user.email || payload.email,
      role: payload.role,
      label: payload.label,
      temporaryPassword: res.temporaryPassword,
      memberError: res.memberError,
      copied: false,
    });
  };

  const handleRetryMemberAssign = async (): Promise<void> => {
    if (!handover) return;
    const targetLabel = handover.label?.trim() || handover.email;

    if (simMode) {
      const ts = Math.floor(Date.now() / 1000);
      setMembers((prev) => {
        const idx = prev.findIndex((m) => m.sub === handover.user.id);
        const entry: Schemas['Member'] = {
          sub: handover.user.id,
          role: handover.role,
          label: targetLabel,
          added_by: me?.sub || SIMULATED_CONFIG_ADMIN_SUB,
          added_at: ts,
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = entry;
          return copy;
        }
        return [...prev, entry];
      });
      setHandover((cur) =>
        cur ? { ...cur, memberError: null, roleAssignedAfterRetry: true } : null,
      );
      return;
    }

    await putMember({
      sub: handover.user.id,
      role: handover.role,
      label: targetLabel,
    });
    const updated = await getMembers();
    setMembers(updated.members || []);
    setHandover((cur) =>
      cur ? { ...cur, memberError: null, roleAssignedAfterRetry: true } : null,
    );
  };

  const handleAssignMember = async (payload: {
    sub: string;
    role: Role;
    label: string | null;
  }): Promise<boolean> => {
    setBusySub(payload.sub);
    setMemberRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[payload.sub];
      return copy;
    });

    try {
      if (simMode) {
        if (payload.sub === SIMULATED_CONFIG_ADMIN_SUB) {
          markImmutableSub(payload.sub);
          const msg =
            '409 · Admin di configurazione immutabile: il sub configurato sul server è sempre admin e non si modifica da qui.';
          setMemberRowErrors((prev) => ({ ...prev, [payload.sub]: msg }));
          throw new Error(msg);
        }

        const ts = Math.floor(Date.now() / 1000);
        setMembers((prev) => {
          const idx = prev.findIndex((m) => m.sub === payload.sub);
          const entry: Schemas['Member'] = {
            sub: payload.sub,
            role: payload.role,
            label: payload.label,
            added_by: me?.sub || SIMULATED_CONFIG_ADMIN_SUB,
            added_at: ts,
          };
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = entry;
            return copy;
          }
          return [...prev, entry];
        });
        return true;
      }

      await putMember({
        sub: payload.sub,
        role: payload.role,
        label: payload.label,
      });
      const updated = await getMembers();
      setMembers(updated.members || []);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        markImmutableSub(payload.sub);
        const msg = `409 · Admin di configurazione immutabile: ${err.detail}`;
        setMemberRowErrors((prev) => ({ ...prev, [payload.sub]: msg }));
        throw new Error(msg);
      }
      if (err instanceof ApiError) {
        setMemberRowErrors((prev) => ({ ...prev, [payload.sub]: err.detail }));
        throw new Error(err.detail);
      }
      throw err;
    } finally {
      setBusySub(null);
    }
  };

  const handleRevokeMember = async (sub: string): Promise<void> => {
    setBusySub(sub);
    setMemberRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[sub];
      return copy;
    });

    try {
      if (simMode) {
        if (sub === SIMULATED_CONFIG_ADMIN_SUB) {
          markImmutableSub(sub);
          setMemberRowErrors((prev) => ({
            ...prev,
            [sub]:
              '409 · Admin di configurazione immutabile: il sub della configurazione è sempre admin e non può essere revocato.',
          }));
          return;
        }
        setMembers((prev) => prev.filter((m) => m.sub !== sub));
        return;
      }

      await putMember({ sub, role: null });
      setMembers((prev) => prev.filter((m) => m.sub !== sub));
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409) {
          markImmutableSub(sub);
          setMemberRowErrors((prev) => ({
            ...prev,
            [sub]: `409 · Admin di configurazione immutabile: ${err.detail}`,
          }));
          return;
        }
        if (err.status === 404) {
          setMembers((prev) => prev.filter((m) => m.sub !== sub));
          return;
        }
        setMemberRowErrors((prev) => ({ ...prev, [sub]: err.detail }));
      } else {
        setMemberRowErrors((prev) => ({
          ...prev,
          [sub]: err instanceof Error ? err.message : 'Revoca ruolo non riuscita.',
        }));
      }
    } finally {
      setBusySub(null);
    }
  };

  const handleToggleBan = async (user: HestiaUser, banned: boolean): Promise<void> => {
    setBusySub(user.id);
    setMemberRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[user.id];
      return copy;
    });

    try {
      if (simMode) {
        if (me?.sub && user.id === me.sub) {
          throw new HestiaError('Non puoi bloccare il tuo account', 403, false, 'cannot_modify_self');
        }
        if (isHestiaProjectAdmin(user)) {
          throw new HestiaError('Gli admin Hestia non si bloccano da qui', 403, false, 'target_is_admin');
        }
        setHestiaUsers((prev) =>
          prev.map((u) =>
            u.id === user.id ? simulateBan(HESTIA_RECORDINGS, u, banned) : u,
          ),
        );
        return;
      }

      const token = authToken.value;
      if (authMode.value !== 'hestia' || !token) {
        throw new Error('Serve un accesso Hestia amministratore per bloccare o sbloccare utenti.');
      }
      const updated = await hestiaAdminSetBanned(token, user.id, banned);
      setHestiaUsers((prev) => prev.map((u) => (u.id === user.id ? updated : u)));
    } catch (err) {
      const fb = describeHestiaError(err, 'ban');
      setMemberRowErrors((prev) => ({
        ...prev,
        [user.id]: `${fb.title}: ${fb.detail}`,
      }));
    } finally {
      setBusySub(null);
    }
  };

  const handleCreateToken = async (payload: {
    name: string;
    role: TokenRole;
    ttl_days: number | null;
  }): Promise<boolean> => {
    if (simMode) {
      const ts = Math.floor(Date.now() / 1000);
      const effectiveDays = payload.ttl_days ?? 366;
      const expiresAt = ts + effectiveDays * 86_400;
      const nextId = tokens.reduce((max, t) => (t.id > max ? t.id : max), 100) + 1;
      const secret = mintSimulatedTokenSecret();

      const info: Schemas['TokenInfo'] = {
        id: nextId,
        name: payload.name,
        role: payload.role,
        created_by: me?.sub || SIMULATED_CONFIG_ADMIN_SUB,
        created_at: ts,
        expires_at: expiresAt,
        last_used: null,
      };
      setTokens((prev) => [info, ...prev]);
      setRevealed({
        id: nextId,
        name: payload.name,
        role: payload.role,
        expires_at: expiresAt,
        token: secret,
        copied: false,
      });
      return true;
    }

    const created = await createToken({
      name: payload.name,
      role: payload.role,
      ttl_days: payload.ttl_days,
    });

    setRevealed({
      id: created.id,
      name: created.name,
      role: created.role,
      expires_at: created.expires_at,
      token: created.token,
      copied: false,
    });

    const refreshed = await getTokens();
    setTokens(refreshed.tokens || []);
    return true;
  };

  const handleDeleteToken = async (id: number): Promise<void> => {
    setBusyTokenId(id);
    setTokenRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });

    try {
      if (simMode) {
        setTokens((prev) => prev.filter((t) => t.id !== id));
        return;
      }

      await deleteToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setTokens((prev) => prev.filter((t) => t.id !== id));
          return;
        }
        setTokenRowErrors((prev) => ({ ...prev, [id]: err.detail }));
      } else {
        setTokenRowErrors((prev) => ({
          ...prev,
          [id]: err instanceof Error ? err.message : 'Revoca token non riuscita.',
        }));
      }
    } finally {
      setBusyTokenId(null);
    }
  };

  const hasNoTelemetry = appState.value != null && appState.value.sample == null;
  const showEmptyTelemetryNote = scenario === 'empty' || hasNoTelemetry;
  const showStaleNote =
    !showEmptyTelemetryNote &&
    stale &&
    (scenario === 'stale' || scenario === 'offline' || appState.value?.link.status !== 'online');

  const identities = mergeIdentities(members, hestiaUsers, now * 1000);
  const adminsCount = members.filter((m) => m.role === 'admin').length;
  const loadFailed = loadStatus === 'error';
  const attentionCount = identities.filter(
    (r) => r.noRole || r.bannedWithRole || r.tempPassword,
  ).length;
  const bannedWithRoleCount = identities.filter((r) => r.bannedWithRole).length;
  const activeTokensCount = tokens.filter((t) => {
    const lc = getTokenLifecycle(t.expires_at, now);
    return lc === 'active' || lc === 'expiring' || lc === 'never';
  }).length;
  const expiredTokensCount = tokens.length - activeTokensCount;

  if (loadStatus === 'loading' && scenario === 'loading') {
    return (
      <section class={styles.page} aria-busy="true">
        <div class={styles.headerBar}>
          <div class="label-tech">ACCESSI · CARICAMENTO</div>
          <h1 class={styles.title}>Registro Identità e Cassaforte Token</h1>
          <div class={styles.skeletonLine} style={{ width: '65%' }} />
          <div class={styles.skeletonLine} style={{ width: '40%' }} />
        </div>
      </section>
    );
  }

  if (loadStatus === 'error' && loadError && scenario === 'error') {
    return (
      <section class={styles.page}>
        <div class={styles.statePanel} role="alert">
          <div class="label-tech">
            ERRORE ACCESSI {loadError.status ? `· HTTP ${loadError.status}` : ''}
          </div>
          <h1 class={styles.title}>{loadError.title}</h1>
          <p class={styles.emptyText}>{loadError.detail}</p>
          <div class={styles.formSubmitRow}>
            <button type="button" class={styles.btnPrimary} onClick={() => void loadData()}>
              Riprova
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!admin) {
    return (
      <section class={styles.page}>
        {showEmptyTelemetryNote && (
          <div class={styles.noticeStrip}>
            <span>
              Nessun campione telemetrico dal sito: l’identità e gli accessi risiedono su{' '}
              <span class="mono">server</span> e restano indipendenti.
            </span>
          </div>
        )}
        {showStaleNote && (
          <div class={`${styles.noticeStrip} ${styles.noticeStripCaution}`}>
            <span>
              Collegamento sito offline o dati stale: l’elenco accessi risiede su{' '}
              <span class="mono">server</span>, non sul regolatore.
            </span>
          </div>
        )}
        <AccessGuard />
      </section>
    );
  }

  return (
    <section class={styles.page}>
      <header class={styles.headerBar}>
        <div class={styles.crossTopLeft} aria-hidden="true" />
        <div class={styles.crossTopRight} aria-hidden="true" />

        <div class={styles.headerTop}>
          <div>
            <div class="label-tech">SISTEMA & SICUREZZA · ACCESSI ADMIN</div>
            <h1 class={styles.title}>Registro Identità e Cassaforte Token</h1>
          </div>

          <div class={styles.headerActions}>
            {simMode && (
              <button type="button" class={styles.btnGhost} onClick={activateSimulatedAdmin}>
                Ripristina demo
              </button>
            )}
            <button
              type="button"
              class={styles.btnSecondary}
              disabled={loadStatus === 'loading'}
              onClick={() => void loadData()}
            >
              {loadStatus === 'loading' ? 'Sincronizzazione…' : 'Aggiorna elenco'}
            </button>
          </div>
        </div>

        <div class={styles.telemetryStrip}>
          <div class={styles.metricCell}>
            <span class="label-tech">ACCOUNT HESTIA</span>
            <span class={`${styles.metricVal} tnum`}>
              {hestiaListStatus === 'ready' ? hestiaUsers.length : '—'}
            </span>
            <span class={styles.metricSub}>
              {hestiaListStatus === 'ready'
                ? 'nel progetto cancello'
                : hestiaListStatus === 'needs_aal2'
                  ? 'richiede TOTP (aal2)'
                  : hestiaListStatus === 'loading'
                    ? 'sincronizzazione…'
                    : hestiaListStatus === 'error'
                      ? 'elenco non disponibile'
                      : 'solo con account Hestia'}
            </span>
          </div>
          <div class={styles.metricCell}>
            <span class="label-tech">MEMBRI CON RUOLO</span>
            <span class={`${styles.metricVal} tnum`}>{loadFailed ? '—' : members.length}</span>
            <span class={`${styles.metricSub} tnum`}>
              {loadFailed ? 'dato non disponibile' : `${adminsCount} admin`}
            </span>
          </div>
          <div class={styles.metricCell}>
            <span class="label-tech">ATTENZIONI</span>
            <span
              class={`${styles.metricVal} tnum`}
              style={{
                color: loadFailed
                  ? undefined
                  : bannedWithRoleCount > 0
                    ? 'var(--risk-critical)'
                    : attentionCount > 0
                      ? 'var(--risk-caution)'
                      : 'var(--energy-float)',
              }}
            >
              {loadFailed ? '—' : attentionCount}
            </span>
            <span class={styles.metricSub}>
              {loadFailed
                ? 'dato non disponibile'
                : attentionCount > 0
                  ? 'senza ruolo / bloccati / temp'
                  : 'tutto allineato'}
            </span>
          </div>
          <div class={styles.metricCell}>
            <span class="label-tech">TOKEN MACCHINA</span>
            <span
              class={`${styles.metricVal} tnum`}
              style={{ color: loadFailed ? undefined : 'var(--energy-float)' }}
            >
              {loadFailed ? '—' : activeTokensCount}
            </span>
            <span class={`${styles.metricSub} tnum`}>
              {loadFailed
                ? 'dato non disponibile'
                : expiredTokensCount > 0
                  ? `${expiredTokensCount} scaduti`
                  : 'tutti attivi'}
            </span>
          </div>
        </div>
      </header>

      {simMode && (
        <div class={`${styles.noticeStrip} ${styles.noticeStripSim}`}>
          <span>
            <strong>Anteprima amministratore simulata</strong> (<span class="mono">?__state=admin</span>):
            il backend demo usa un token <span class="mono">operator</span>, quindi le modifiche qui
            sono simulate localmente. Prova anche la revoca su <span class="mono">demo-admin</span>{' '}
            per verificare il blocco <span class="mono">409</span>.
          </span>
        </div>
      )}

      {showStaleNote && (
        <div class={`${styles.noticeStrip} ${styles.noticeStripCaution}`}>
          <span>
            <strong>Collegamento sito offline / dati stale:</strong> la gestione di membri Hestia e
            token macchina opera direttamente su <span class="mono">server</span> e resta
            disponibile.
          </span>
        </div>
      )}

      {loadStatus === 'loading' ? (
        <div class={styles.statePanel} aria-busy="true">
          <div class="label-tech">CARICAMENTO ARCHIVI ACCESSI…</div>
          <div class={styles.skeletonLine} style={{ width: '75%' }} />
          <div class={styles.skeletonLine} style={{ width: '55%' }} />
          <div class={styles.skeletonLine} style={{ width: '68%' }} />
        </div>
      ) : loadStatus === 'error' && loadError ? (
        <div class={styles.statePanel} role="alert">
          <div class="label-tech">
            ERRORE LETTURA {loadError.status ? `· HTTP ${loadError.status}` : ''}
          </div>
          <h2 class={styles.bankTitle}>{loadError.title}</h2>
          <p class={styles.emptyText}>{loadError.detail}</p>
          <div class={styles.formSubmitRow}>
            <button type="button" class={styles.btnPrimary} onClick={() => void loadData()}>
              Riprova caricamento
            </button>
          </div>
        </div>
      ) : (
        <div class={styles.splitGrid}>
          <div class={styles.leftStack}>
            <ProjectUserCreator
              simMode={simMode}
              handover={handover}
              onCreateUser={handleCreateProjectUser}
              onRetryMemberAssign={handleRetryMemberAssign}
              onMarkHandoverCopied={() =>
                setHandover((cur) => (cur ? { ...cur, copied: true } : null))
              }
              onCloseHandover={() => setHandover(null)}
            />

            <MembersRegistry
              identities={identities}
              hestiaStatus={hestiaListStatus}
              hestiaError={hestiaListError}
              currentUserSub={me?.sub}
              immutableSubs={immutableSubs}
              rowErrors={memberRowErrors}
              busySub={busySub}
              onRetryHestiaList={loadHestiaUsers}
              onAssignMember={handleAssignMember}
              onRevokeMember={handleRevokeMember}
              onToggleBan={handleToggleBan}
            />
          </div>

          <TokenVault
            tokens={tokens}
            nowSec={now}
            revealed={revealed}
            busyTokenId={busyTokenId}
            tokenRowErrors={tokenRowErrors}
            onCreateToken={handleCreateToken}
            onMarkRevealedCopied={() =>
              setRevealed((cur) => (cur ? { ...cur, copied: true } : null))
            }
            onCloseRevealed={() => setRevealed(null)}
            onDeleteToken={handleDeleteToken}
          />
        </div>
      )}
    </section>
  );
}
