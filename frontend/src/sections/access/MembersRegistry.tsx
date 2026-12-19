import { useState } from 'preact/hooks';
import type { HestiaUser } from '@/core/api/hestia';
import type { Role } from '@/core/api/types';
import { fmtDateTime } from '@/core/format';
import { navigate } from '@/core/router';
import {
  ROLE_META,
  ROLE_ORDER,
  copyToClipboard,
  fmtIsoDateTime,
  type HestiaErrorFeedback,
  type UnifiedIdentity,
} from './accessData';
import styles from './AccessSection.module.css';

export type HestiaDirectoryStatus =
  | 'ready'
  | 'loading'
  | 'needs_hestia'
  | 'needs_aal2'
  | 'not_configured'
  | 'error';

type IdentityFilter = 'all' | 'attention' | 'banned';

interface MembersRegistryProps {
  identities: UnifiedIdentity[];
  hestiaStatus: HestiaDirectoryStatus;
  hestiaError: HestiaErrorFeedback | null;
  currentUserSub: string | null | undefined;
  immutableSubs: Set<string>;
  rowErrors: Record<string, string>;
  busySub: string | null;
  onRetryHestiaList: () => Promise<void>;
  onAssignMember: (payload: { sub: string; role: Role; label: string | null }) => Promise<boolean>;
  onRevokeMember: (sub: string) => Promise<void>;
  onToggleBan: (user: HestiaUser, banned: boolean) => Promise<void>;
}

export function MembersRegistry({
  identities,
  hestiaStatus,
  hestiaError,
  currentUserSub,
  immutableSubs,
  rowErrors,
  busySub,
  onRetryHestiaList,
  onAssignMember,
  onRevokeMember,
  onToggleBan,
}: MembersRegistryProps) {
  const [filter, setFilter] = useState<IdentityFilter>('all');
  const [newSub, setNewSub] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newRole, setNewRole] = useState<Role>('viewer');
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);

  const [confirmRevokeSub, setConfirmRevokeSub] = useState<string | null>(null);
  const [confirmBanTarget, setConfirmBanTarget] = useState<{
    user: HestiaUser;
    nextBanned: boolean;
    displayName: string;
  } | null>(null);
  const [confirmSelfDemote, setConfirmSelfDemote] = useState<{
    sub: string;
    role: Role;
    label: string | null;
  } | null>(null);
  const [editingLabelSub, setEditingLabelSub] = useState<string | null>(null);
  const [editingLabelValue, setEditingLabelValue] = useState('');
  const [copiedSub, setCopiedSub] = useState<string | null>(null);

  const attentionCount = identities.filter(
    (r) => r.noRole || r.bannedWithRole || r.tempPassword,
  ).length;
  const bannedCount = identities.filter((r) => r.banned).length;

  const visibleIdentities = identities.filter((r) => {
    if (filter === 'attention') return r.noRole || r.bannedWithRole || r.tempPassword;
    if (filter === 'banned') return r.banned;
    return true;
  });

  const handleCopySub = async (sub: string) => {
    const ok = await copyToClipboard(sub);
    if (ok) {
      setCopiedSub(sub);
      window.setTimeout(() => {
        setCopiedSub((cur) => (cur === sub ? null : cur));
      }, 1800);
    }
  };

  const handleRolePick = async (row: UnifiedIdentity, nextRole: Role) => {
    if (row.role === nextRole || busySub === row.id) return;
    const labelToKeep = row.member?.label ?? row.hestiaUser?.email ?? null;
    if (row.id === currentUserSub && nextRole !== 'admin') {
      setConfirmRevokeSub(null);
      setConfirmBanTarget(null);
      setConfirmSelfDemote({ sub: row.id, role: nextRole, label: labelToKeep });
      return;
    }
    setConfirmSelfDemote(null);
    setConfirmRevokeSub(null);
    setConfirmBanTarget(null);
    try {
      await onAssignMember({
        sub: row.id,
        role: nextRole,
        label: labelToKeep,
      });
    } catch {
      // L'errore è già mostrato inline su rowErrors[row.id].
    }
  };

  const handleSaveLabel = async (row: UnifiedIdentity) => {
    if (!row.role) return;
    const clean = editingLabelValue.trim();
    try {
      const ok = await onAssignMember({
        sub: row.id,
        role: row.role,
        label: clean || null,
      });
      if (ok) {
        setEditingLabelSub(null);
        setEditingLabelValue('');
      }
    } catch {
      // Errore gestito in rowErrors.
    }
  };

  const handleConfirmRevoke = async (sub: string) => {
    await onRevokeMember(sub);
    setConfirmRevokeSub(null);
  };

  const handleConfirmBan = async () => {
    if (!confirmBanTarget) return;
    await onToggleBan(confirmBanTarget.user, confirmBanTarget.nextBanned);
    setConfirmBanTarget(null);
  };

  const handleAddSubmit = async (e: Event) => {
    e.preventDefault();
    const cleanSub = newSub.trim();
    const cleanLabel = newLabel.trim();
    setFormError(null);
    setFormNotice(null);

    if (!cleanSub) {
      setFormError('Inserisci il sub Hestia dell’utente esistente.');
      return;
    }

    setFormBusy(true);
    try {
      const ok = await onAssignMember({
        sub: cleanSub,
        role: newRole,
        label: cleanLabel || null,
      });
      if (ok) {
        setNewSub('');
        setNewLabel('');
        setNewRole('viewer');
        setFormNotice(`Ruolo ${newRole} assegnato a ${cleanLabel || cleanSub}.`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Assegnazione non riuscita.');
    } finally {
      setFormBusy(false);
    }
  };

  const selectedRoleInfo = ROLE_META[newRole];

  return (
    <section class={styles.bank} aria-labelledby="members-heading">
      <header class={styles.bankHeader}>
        <div>
          <div class="label-tech">BANCO 01 · RUBRICA ACCOUNT HESTIA & RUOLI APP</div>
          <h2 id="members-heading" class={styles.bankTitle}>
            Persone, Account e Permessi
          </h2>
        </div>
        <span class={`${styles.bankCounter} tnum`}>{identities.length} ACCOUNT</span>
      </header>

      <div class={styles.bankBody}>
        {/* Stato caricamento / disponibilità elenco Hestia */}
        {hestiaStatus === 'loading' && (
          <div class={styles.noticeStrip} role="status">
            <span>Sincronizzazione elenco account Hestia del progetto…</span>
          </div>
        )}

        {hestiaStatus === 'needs_aal2' && (
          <div class={`${styles.hestiaGateBox} ${styles.hestiaGateCaution}`} role="note">
            <div class="label-tech">ELENCO ACCOUNT HESTIA · SERVE AAL2</div>
            <p class={styles.emptyText}>
              Qui sotto vedi i ruoli salvati su <span class="mono">mpptd</span>. Per vedere anche
              gli account Hestia senza ruolo, le password provvisorie e bloccare/sbloccare utenti,
              conferma il codice TOTP nella sezione Accesso.
            </p>
            <div class={styles.formSubmitRow}>
              <button
                type="button"
                class={styles.btnSecondary}
                onClick={() => navigate('/accesso')}
              >
                Verifica TOTP in Accesso
              </button>
            </div>
          </div>
        )}

        {hestiaStatus === 'needs_hestia' && (
          <div class={styles.hestiaGateBox} role="note">
            <div class="label-tech">ELENCO HESTIA NON DISPONIBILE CON QUESTA SESSIONE</div>
            <p class={styles.emptyText}>
              Con un token macchina o una sessione non Hestia sono visibili solo i membri già
              registrati su <span class="mono">mpptd</span>, senza stato di blocco né elenco account
              Hestia.
            </p>
          </div>
        )}

        {hestiaStatus === 'not_configured' && (
          <div class={styles.hestiaGateBox} role="note">
            <div class="label-tech">HESTIA NON CONFIGURATO NELLA BUILD</div>
            <p class={styles.emptyText}>
              <span class="mono">VITE_HESTIA_ANON_KEY</span> assente: mostrati solo i membri di{' '}
              <span class="mono">mpptd</span>.
            </p>
          </div>
        )}

        {hestiaStatus === 'error' && hestiaError && (
          <div class={styles.richError} role="alert">
            <div class={styles.richErrorHead}>
              <span class={styles.richErrorTitle}>{hestiaError.title}</span>
              {hestiaError.code && <span class={`${styles.tagBadge} mono`}>{hestiaError.code}</span>}
            </div>
            <p class={styles.richErrorDetail}>
              {hestiaError.detail} I membri di <span class="mono">mpptd</span> restano visibili
              sotto.
            </p>
            <div class={styles.confirmActions}>
              {hestiaError.needsTotp ? (
                <button
                  type="button"
                  class={styles.btnSecondary}
                  onClick={() => navigate('/accesso')}
                >
                  Verifica TOTP in Accesso
                </button>
              ) : (
                <button
                  type="button"
                  class={styles.btnSecondary}
                  onClick={() => void onRetryHestiaList()}
                >
                  Riprova elenco Hestia
                </button>
              )}
            </div>
          </div>
        )}

        {/* Filtri rapidi quando ci sono attenzioni o account bloccati */}
        {identities.length > 0 && (attentionCount > 0 || bannedCount > 0) && (
          <div class={styles.filterRow} role="group" aria-label="Filtra account">
            <button
              type="button"
              class={`${styles.filterBtn} ${filter === 'all' ? styles.filterBtnActive : ''}`}
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              <span>Tutti</span>
              <span class="tnum">{identities.length}</span>
            </button>
            {attentionCount > 0 && (
              <button
                type="button"
                class={`${styles.filterBtn} ${filter === 'attention' ? styles.filterBtnActive : ''}`}
                aria-pressed={filter === 'attention'}
                onClick={() => setFilter('attention')}
              >
                <span class={styles.filterDotCaution} aria-hidden="true" />
                <span>Attenzioni</span>
                <span class="tnum">{attentionCount}</span>
              </button>
            )}
            {bannedCount > 0 && (
              <button
                type="button"
                class={`${styles.filterBtn} ${filter === 'banned' ? styles.filterBtnActive : ''}`}
                aria-pressed={filter === 'banned'}
                onClick={() => setFilter('banned')}
              >
                <span class={styles.filterDotCritical} aria-hidden="true" />
                <span>Bloccati</span>
                <span class="tnum">{bannedCount}</span>
              </button>
            )}
          </div>
        )}

        {identities.length === 0 ? (
          <div class={styles.emptyBox}>
            <div class="label-tech">ARCHIVIO ACCOUNT VUOTO</div>
            <p class={styles.emptyText}>
              Nessun utente registrato al momento. Usa il modulo sopra per creare la prima persona
              sul cancello e consegnarle la password provvisoria.
            </p>
          </div>
        ) : visibleIdentities.length === 0 ? (
          <div class={styles.emptyBox}>
            <div class="label-tech">NESSUNA CORRISPONDENZA</div>
            <p class={styles.emptyText}>
              Nessun account corrisponde al filtro attivo.
            </p>
            <div class={styles.formSubmitRow}>
              <button type="button" class={styles.btnGhost} onClick={() => setFilter('all')}>
                Mostra tutti ({identities.length})
              </button>
            </div>
          </div>
        ) : (
          <ul class={styles.memberList}>
            {visibleIdentities.map((row) => {
              const m = row.member;
              const u = row.hestiaUser;
              const role = row.role;
              const isSelf = Boolean(currentUserSub && row.id === currentUserSub);
              const isImmutable = immutableSubs.has(row.id);
              const isConfigSeeded = m?.added_by === 'config';
              const isBusy = busySub === row.id;
              const rowErr = rowErrors[row.id];
              const revoking = confirmRevokeSub === row.id;
              const editingLabel = editingLabelSub === row.id;
              const selfDemoting = confirmSelfDemote?.sub === row.id ? confirmSelfDemote : null;
              const banConfirm = confirmBanTarget?.user.id === row.id ? confirmBanTarget : null;

              const primaryName =
                m?.label?.trim() || u?.email || 'Utente senza etichetta';
              const secondaryEmail =
                u?.email && u.email !== primaryName ? u.email : null;

              const accentColor = row.banned
                ? 'var(--risk-critical)'
                : row.noRole
                  ? 'var(--risk-caution)'
                  : role
                    ? ROLE_META[role].colorVar
                    : 'var(--line-strong)';

              const canToggleBan = Boolean(u && !isSelf && !row.isHestiaAdmin);

              return (
                <li
                  key={row.id}
                  class={`${styles.memberRow} ${isImmutable ? styles.memberRowLocked : ''} ${
                    row.banned ? styles.memberRowBanned : ''
                  } ${row.noRole && !row.banned ? styles.memberRowNoRole : ''}`}
                  style={{ '--accent-row': accentColor } as Record<string, string>}
                >
                  <div class={styles.memberStrip} aria-hidden="true" />

                  <div class={styles.memberContent}>
                    <div class={styles.memberTop}>
                      <div class={styles.memberIdentity}>
                        <div class={styles.memberLabelLine}>
                          <span class={styles.memberLabel}>{primaryName}</span>
                          {isSelf && <span class={`${styles.tagBadge} mono`}>TU</span>}
                          {row.isHestiaAdmin && (
                            <span class={`${styles.tagBadge} ${styles.tagHestiaAdmin} mono`}>
                              ADMIN HESTIA
                            </span>
                          )}
                          {(isImmutable || isConfigSeeded) && (
                            <span class={`${styles.tagBadge} ${styles.tagConfig} mono`}>
                              {isImmutable ? '409 · CONFIG IMMUTABILE' : 'CONFIG'}
                            </span>
                          )}
                          {row.tempPassword && (
                            <span class={`${styles.tagBadge} ${styles.tagTempPwd} mono`}>
                              PASSWORD PROVVISORIA
                            </span>
                          )}
                          {row.noRole && (
                            <span class={`${styles.tagBadge} ${styles.tagNoRole} mono`}>
                              SENZA RUOLO APP
                            </span>
                          )}
                          {row.banned && (
                            <span class={`${styles.tagBadge} ${styles.tagBanned} mono`}>
                              ACCOUNT BLOCCATO
                            </span>
                          )}
                        </div>

                        {secondaryEmail && (
                          <div class={`${styles.memberEmailLine} mono`}>{secondaryEmail}</div>
                        )}

                        <div class={styles.subLine}>
                          <code class={`${styles.subCode} mono`}>{row.id}</code>
                          <button
                            type="button"
                            class={styles.microBtn}
                            onClick={() => void handleCopySub(row.id)}
                            title="Copia identificativo sub"
                          >
                            {copiedSub === row.id ? 'Copiato' : 'Copia sub'}
                          </button>
                        </div>
                      </div>

                      {row.bannedWithRole && role && (
                        <div
                          class={`${styles.anomalyBar} ${styles.anomalyBarCritical}`}
                          role="note"
                        >
                          <strong>Ruolo attivo su account bloccato:</strong> ha il ruolo{' '}
                          <span class="mono">{role.toUpperCase()}</span> in{' '}
                          <span class="mono">mpptd</span> ma l’account Hestia è bloccato e non può
                          accedere finché non lo sblocchi.
                        </div>
                      )}

                      {row.noRole && (
                        <div class={styles.anomalyBar} role="note">
                          <strong>Account Hestia senza ruolo nell’app:</strong>{' '}
                          {row.banned
                            ? 'l’account è bloccato e privo di ruolo.'
                            : 'scegli Viewer, Operator o Admin qui sotto per abilitarlo.'}
                        </div>
                      )}

                      <div
                        class={styles.roleMatrix}
                        role="group"
                        aria-label={`Ruolo app per ${primaryName}`}
                      >
                        {ROLE_ORDER.map((r) => {
                          const rMeta = ROLE_META[r];
                          const active = role === r;
                          return (
                            <button
                              key={r}
                              type="button"
                              disabled={isBusy || isImmutable}
                              aria-pressed={active}
                              class={`${styles.roleMatrixBtn} ${active ? styles.roleMatrixBtnActive : ''}`}
                              style={
                                active
                                  ? {
                                      color: rMeta.colorVar,
                                      borderColor: rMeta.colorVar,
                                      backgroundColor: rMeta.dimVar,
                                    }
                                  : undefined
                              }
                              onClick={() => void handleRolePick(row, r)}
                            >
                              <span class={`${styles.roleShort} mono`}>{rMeta.short}</span>
                              <span class={styles.roleWord}>{rMeta.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {editingLabel && m && (
                      <div class={styles.inlineEditRow}>
                        <input
                          type="text"
                          value={editingLabelValue}
                          onInput={(e) => setEditingLabelValue((e.target as HTMLInputElement).value)}
                          placeholder="Nuova etichetta leggibile"
                          class={styles.input}
                          aria-label="Nuova etichetta membro"
                          disabled={isBusy}
                        />
                        <button
                          type="button"
                          class={styles.btnSecondary}
                          disabled={isBusy}
                          onClick={() => void handleSaveLabel(row)}
                        >
                          Salva
                        </button>
                        <button
                          type="button"
                          class={styles.btnGhost}
                          disabled={isBusy}
                          onClick={() => setEditingLabelSub(null)}
                        >
                          Annulla
                        </button>
                      </div>
                    )}

                    <div class={styles.memberMetaBar}>
                      <div class={styles.memberMetaItems}>
                        {u && (
                          <>
                            <span class="tnum">
                              Accesso:{' '}
                              <strong>
                                {u.last_sign_in_at ? fmtIsoDateTime(u.last_sign_in_at) : 'Mai entrato'}
                              </strong>
                            </span>
                            <span class={styles.metaSep}>·</span>
                            <span>
                              TOTP: <strong>{row.hasTotp ? 'Attivo' : 'Assente'}</strong>
                            </span>
                            {u.created_at && (
                              <>
                                <span class={styles.metaSep}>·</span>
                                <span class="tnum">
                                  Creato: <strong>{fmtIsoDateTime(u.created_at)}</strong>
                                </span>
                              </>
                            )}
                          </>
                        )}
                        {m && (
                          <>
                            {u && <span class={styles.metaSep}>·</span>}
                            <span class="tnum">
                              Ruolo:{' '}
                              <strong>{m.added_at ? fmtDateTime(m.added_at) : '—'}</strong>
                            </span>
                            <span class={styles.metaSep}>·</span>
                            <span class="mono">
                              Da: <strong>{m.added_by || '—'}</strong>
                            </span>
                          </>
                        )}
                      </div>

                      <div class={styles.memberActions}>
                        {m && !isImmutable && !editingLabel && (
                          <button
                            type="button"
                            class={styles.microBtn}
                            disabled={isBusy}
                            onClick={() => {
                              setEditingLabelSub(row.id);
                              setEditingLabelValue(m.label || '');
                              setConfirmRevokeSub(null);
                              setConfirmBanTarget(null);
                            }}
                          >
                            Etichetta
                          </button>
                        )}

                        {u && canToggleBan && !banConfirm && (
                          <button
                            type="button"
                            class={`${styles.microBtn} ${
                              row.banned ? styles.microBtnUnban : styles.microBtnDanger
                            }`}
                            disabled={isBusy}
                            onClick={() => {
                              setConfirmBanTarget({
                                user: u,
                                nextBanned: !row.banned,
                                displayName: primaryName,
                              });
                              setConfirmRevokeSub(null);
                              setConfirmSelfDemote(null);
                              setEditingLabelSub(null);
                            }}
                          >
                            {row.banned ? 'Sblocca account' : 'Blocca account'}
                          </button>
                        )}

                        {u && !canToggleBan && (
                          <span class={styles.lockedActionNote}>
                            {isSelf ? 'Non bloccabile (tu)' : 'Admin Hestia protetto'}
                          </span>
                        )}

                        {m && !isImmutable && !revoking && (
                          <button
                            type="button"
                            class={`${styles.microBtn} ${styles.microBtnDanger}`}
                            disabled={isBusy}
                            onClick={() => {
                              setConfirmRevokeSub(row.id);
                              setConfirmSelfDemote(null);
                              setConfirmBanTarget(null);
                              setEditingLabelSub(null);
                            }}
                          >
                            Revoca ruolo
                          </button>
                        )}
                      </div>
                    </div>

                    {banConfirm && (
                      <div
                        class={`${styles.confirmStrip} ${
                          !banConfirm.nextBanned ? styles.confirmStripSafe : ''
                        }`}
                        role="alert"
                      >
                        <div class={styles.confirmText}>
                          {banConfirm.nextBanned ? (
                            <>
                              Bloccare l’account Hestia di <strong>{banConfirm.displayName}</strong>?
                              Le sessioni attive saranno chiuse e non potrà più accedere finché non
                              lo sblocchi.
                            </>
                          ) : (
                            <>
                              Sbloccare l’account Hestia di <strong>{banConfirm.displayName}</strong>?
                              La persona potrà accedere di nuovo con la propria password.
                            </>
                          )}
                        </div>
                        <div class={styles.confirmActions}>
                          <button
                            type="button"
                            class={
                              banConfirm.nextBanned ? styles.btnDangerSolid : styles.btnUnbanSolid
                            }
                            disabled={isBusy}
                            onClick={() => void handleConfirmBan()}
                          >
                            {isBusy
                              ? 'Aggiornamento…'
                              : banConfirm.nextBanned
                                ? 'Conferma blocco'
                                : 'Conferma sblocco'}
                          </button>
                          <button
                            type="button"
                            class={styles.btnGhost}
                            disabled={isBusy}
                            onClick={() => setConfirmBanTarget(null)}
                          >
                            Annulla
                          </button>
                        </div>
                      </div>
                    )}

                    {selfDemoting && (
                      <div class={styles.confirmStrip} role="alert">
                        <div class={styles.confirmText}>
                          Stai abbassando il tuo ruolo a{' '}
                          <span class="mono">{selfDemoting.role.toUpperCase()}</span>: perderai
                          l’accesso a questa sezione.
                        </div>
                        <div class={styles.confirmActions}>
                          <button
                            type="button"
                            class={styles.btnDangerOutline}
                            disabled={isBusy}
                            onClick={async () => {
                              try {
                                await onAssignMember({
                                  sub: selfDemoting.sub,
                                  role: selfDemoting.role,
                                  label: selfDemoting.label,
                                });
                              } finally {
                                setConfirmSelfDemote(null);
                              }
                            }}
                          >
                            Conferma cambio
                          </button>
                          <button
                            type="button"
                            class={styles.btnGhost}
                            disabled={isBusy}
                            onClick={() => setConfirmSelfDemote(null)}
                          >
                            Annulla
                          </button>
                        </div>
                      </div>
                    )}

                    {revoking && (
                      <div class={styles.confirmStrip} role="alert">
                        <div class={styles.confirmText}>
                          Revocare il ruolo a <strong>{primaryName}</strong>? L’account Hestia resta
                          esistente, ma l’utente non potrà più operare sul cancello finché non gli
                          verrà riassegnato un ruolo.
                        </div>
                        <div class={styles.confirmActions}>
                          <button
                            type="button"
                            class={styles.btnDangerSolid}
                            disabled={isBusy}
                            onClick={() => void handleConfirmRevoke(row.id)}
                          >
                            {isBusy ? 'Revoca in corso…' : 'Conferma revoca'}
                          </button>
                          <button
                            type="button"
                            class={styles.btnGhost}
                            disabled={isBusy}
                            onClick={() => setConfirmRevokeSub(null)}
                          >
                            Annulla
                          </button>
                        </div>
                      </div>
                    )}

                    {rowErr && (
                      <div class={styles.inlineError} role="alert">
                        {rowErr}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Assegnazione manuale avanzata per sub già esistente */}
        <details class={styles.advancedDisclosure}>
          <summary class={styles.advancedSummary}>
            <span>Assegna ruolo manuale tramite sub Hestia</span>
            <span class="mono">+</span>
          </summary>

          <div class={styles.advancedBody}>
            <form class={styles.provisionForm} onSubmit={handleAddSubmit} noValidate>
              <div class={styles.formRowTwo}>
                <div class={styles.field}>
                  <label for="member-sub" class={styles.fieldLabel}>
                    Identificativo <span class="mono">sub</span> Hestia *
                  </label>
                  <input
                    id="member-sub"
                    type="text"
                    class={`${styles.input} mono`}
                    placeholder="es. 550e8400-e29b-41d4-a716-446655440000"
                    value={newSub}
                    onInput={(e) => setNewSub((e.target as HTMLInputElement).value)}
                    disabled={formBusy}
                    autocomplete="off"
                    spellcheck={false}
                  />
                </div>

                <div class={styles.field}>
                  <label for="member-label" class={styles.fieldLabel}>
                    Etichetta leggibile (opzionale)
                  </label>
                  <input
                    id="member-label"
                    type="text"
                    class={styles.input}
                    placeholder="es. Andrea · Telefono"
                    value={newLabel}
                    onInput={(e) => setNewLabel((e.target as HTMLInputElement).value)}
                    disabled={formBusy}
                  />
                </div>
              </div>

              <div class={styles.field}>
                <span class={styles.fieldLabel}>Livello privilegio</span>
                <div class={styles.segmentedBar} role="radiogroup" aria-label="Ruolo nuovo membro">
                  {ROLE_ORDER.map((r) => {
                    const info = ROLE_META[r];
                    const active = newRole === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        class={`${styles.segOption} ${active ? styles.segOptionActive : ''}`}
                        style={
                          active
                            ? {
                                color: info.colorVar,
                                borderColor: info.colorVar,
                                backgroundColor: info.dimVar,
                              }
                            : undefined
                        }
                        onClick={() => setNewRole(r)}
                        disabled={formBusy}
                      >
                        {info.label}
                      </button>
                    );
                  })}
                </div>
                <div class={styles.fieldHint}>{selectedRoleInfo.scope}</div>
              </div>

              {formError && (
                <div class={styles.inlineError} role="alert">
                  {formError}
                </div>
              )}
              {formNotice && (
                <div class={styles.inlineSuccess} role="status">
                  {formNotice}
                </div>
              )}

              <div class={styles.formSubmitRow}>
                <button type="submit" class={styles.btnSecondary} disabled={formBusy}>
                  {formBusy ? 'Salvataggio…' : 'Assegna ruolo al sub'}
                </button>
              </div>
            </form>
          </div>
        </details>
      </div>
    </section>
  );
}
