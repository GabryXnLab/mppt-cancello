import { useState } from 'preact/hooks';
import type { Schemas } from '@/core/api/types';
import { fmtAge, fmtDateTime } from '@/core/format';
import {
  ROLE_META,
  TOKEN_ROLES,
  TTL_PRESETS,
  copyToClipboard,
  fmtExpiryFull,
  getTokenLifecycle,
  type RevealedToken,
  type TokenRole,
} from './accessData';
import styles from './AccessSection.module.css';

interface TokenVaultProps {
  tokens: Schemas['TokenInfo'][];
  nowSec: number;
  revealed: RevealedToken | null;
  busyTokenId: number | null;
  tokenRowErrors: Record<number, string>;
  onCreateToken: (payload: {
    name: string;
    role: TokenRole;
    ttl_days: number | null;
  }) => Promise<boolean>;
  onMarkRevealedCopied: () => void;
  onCloseRevealed: () => void;
  onDeleteToken: (id: number) => Promise<void>;
}

const LIFECYCLE_META = {
  active: { label: 'ATTIVO', colorVar: 'var(--energy-float)', dimVar: 'var(--energy-float-dim)' },
  expiring: {
    label: 'IN SCADENZA',
    colorVar: 'var(--risk-caution)',
    dimVar: 'var(--risk-caution-dim)',
  },
  expired: {
    label: 'SCADUTO',
    colorVar: 'var(--risk-critical)',
    dimVar: 'var(--risk-critical-dim)',
  },
  never: {
    label: 'PERMANENTE',
    colorVar: 'var(--energy-absorb)',
    dimVar: 'var(--energy-absorb-dim)',
  },
};

export function TokenVault({
  tokens,
  nowSec,
  revealed,
  busyTokenId,
  tokenRowErrors,
  onCreateToken,
  onMarkRevealedCopied,
  onCloseRevealed,
  onDeleteToken,
}: TokenVaultProps) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<TokenRole>('viewer');
  const [presetId, setPresetId] = useState<string>('90d');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [copyFeedback, setCopyFeedback] = useState<'token' | 'bearer' | null>(null);
  const [closeConfirmPending, setCloseConfirmPending] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const selectedPreset = TTL_PRESETS.find((p) => p.id === presetId) ?? TTL_PRESETS[1];

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const cleanName = name.trim();
    setCreateError(null);
    if (!cleanName) {
      setCreateError('Inserisci un nome descrittivo per il token (es. iris-collector).');
      return;
    }

    setCreateBusy(true);
    setCloseConfirmPending(false);
    setCopyFeedback(null);
    try {
      const ok = await onCreateToken({
        name: cleanName,
        role,
        ttl_days: selectedPreset.days,
      });
      if (ok) {
        setName('');
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Creazione token non riuscita.');
    } finally {
      setCreateBusy(false);
    }
  };

  const handleCopy = async (kind: 'token' | 'bearer') => {
    if (!revealed) return;
    const text = kind === 'token' ? revealed.token : `Authorization: Bearer ${revealed.token}`;
    const ok = await copyToClipboard(text);
    if (ok) {
      onMarkRevealedCopied();
      setCloseConfirmPending(false);
      setCopyFeedback(kind);
      window.setTimeout(() => {
        setCopyFeedback((cur) => (cur === kind ? null : cur));
      }, 2200);
    }
  };

  const handleRequestClose = () => {
    if (!revealed) return;
    if (revealed.copied) {
      setCloseConfirmPending(false);
      onCloseRevealed();
      return;
    }
    setCloseConfirmPending(true);
  };

  const sortedTokens = [...tokens].sort((a, b) => {
    const la = getTokenLifecycle(a.expires_at, nowSec) === 'expired' ? 1 : 0;
    const lb = getTokenLifecycle(b.expires_at, nowSec) === 'expired' ? 1 : 0;
    if (la !== lb) return la - lb;
    return b.id - a.id;
  });

  return (
    <section class={styles.bank} aria-labelledby="tokens-heading">
      <header class={styles.bankHeader}>
        <div>
          <div class="label-tech">BANCO 02 · CREDENZIALI MACCHINA</div>
          <h2 id="tokens-heading" class={styles.bankTitle}>
            Cassaforte Token
          </h2>
        </div>
        <span class={`${styles.bankCounter} tnum`}>{tokens.length} EMESSI</span>
      </header>

      <div class={styles.bankBody}>
        {/* Camera di rivelazione one-shot */}
        {revealed && (
          <div class={styles.revealChamber} role="region" aria-live="polite" aria-label="Rivelazione token one-shot">
            <div class={styles.revealHeader}>
              <div class={styles.revealAlertTag}>
                <span class={styles.revealPulse} aria-hidden="true" />
                <span class="mono">RIVELAZIONE ONE-SHOT · IRREVERSIBILE</span>
              </div>
              <span class={`${styles.tagBadge} mono`}>#{revealed.id}</span>
            </div>

            <p class={styles.revealWarning}>
              <strong>Copia ora: questo segreto non sarà mai più mostrato.</strong> Il server
              conserva soltanto l’impronta SHA-256 e non può ricostruire il valore in chiaro dopo la
              chiusura.
            </p>

            <div class={styles.revealMeta}>
              <span class={styles.revealMetaItem}>
                Nome: <strong>{revealed.name}</strong>
              </span>
              <span class={styles.metaSep}>·</span>
              <span class={styles.revealMetaItem}>
                Ruolo: <strong class="mono">{revealed.role.toUpperCase()}</strong>
              </span>
              <span class={styles.metaSep}>·</span>
              <span class={`${styles.revealMetaItem} tnum`}>
                Scadenza: <strong>{fmtExpiryFull(revealed.expires_at, nowSec)}</strong>
              </span>
            </div>

            <div class={styles.secretSlot}>
              <code class={`${styles.secretCode} mono`}>{revealed.token}</code>
            </div>

            <div class={styles.revealActions}>
              <button
                type="button"
                class={styles.btnRevealCopy}
                onClick={() => void handleCopy('token')}
              >
                {copyFeedback === 'token'
                  ? 'Token copiato negli appunti ✓'
                  : revealed.copied
                    ? 'Copia nuovamente'
                    : 'Copia token'}
              </button>

              <button
                type="button"
                class={styles.btnSecondary}
                onClick={() => void handleCopy('bearer')}
              >
                {copyFeedback === 'bearer' ? 'Header Bearer copiato ✓' : 'Copia Bearer'}
              </button>

              {!closeConfirmPending && (
                <button
                  type="button"
                  class={styles.btnGhost}
                  onClick={handleRequestClose}
                >
                  {revealed.copied ? 'Ho copiato · Chiudi camera' : 'Chiudi'}
                </button>
              )}
            </div>

            {closeConfirmPending && (
              <div class={styles.confirmStrip} role="alert">
                <div class={styles.confirmText}>
                  Non risulta ancora nessuna copia del segreto. Se chiudi questa camera non potrai
                  recuperare il token e dovrai generarne uno nuovo.
                </div>
                <div class={styles.confirmActions}>
                  <button
                    type="button"
                    class={styles.btnDangerOutline}
                    onClick={() => {
                      setCloseConfirmPending(false);
                      onCloseRevealed();
                    }}
                  >
                    Chiudi senza copiare
                  </button>
                  <button
                    type="button"
                    class={styles.btnSecondary}
                    onClick={() => setCloseConfirmPending(false)}
                  >
                    Torna a copiare
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Generatore token */}
        <form class={styles.subForm} onSubmit={handleSubmit} noValidate>
          <div class={styles.subFormHeader}>
            <span class="label-tech">CONIA NUOVO TOKEN MACCHINA</span>
          </div>

          <div class={styles.field}>
            <label for="token-name" class={styles.fieldLabel}>
              Nome integrazione / dispositivo *
            </label>
            <input
              id="token-name"
              type="text"
              class={styles.input}
              placeholder="es. iris-collector, script-backup"
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              disabled={createBusy}
              autocomplete="off"
            />
          </div>

          <div class={styles.field}>
            <span class={styles.fieldLabel}>Ruolo token (mai admin)</span>
            <div class={styles.segmentedBarTwo} role="radiogroup" aria-label="Ruolo token macchina">
              {TOKEN_ROLES.map((r) => {
                const info = ROLE_META[r];
                const active = role === r;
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
                    onClick={() => setRole(r)}
                    disabled={createBusy}
                  >
                    {info.label}
                  </button>
                );
              })}
            </div>
            <div class={styles.fieldHint}>
              {ROLE_META[role].scope}. Il ruolo <span class="mono">admin</span> è vietato sui token
              macchina.
            </div>
          </div>

          <div class={styles.field}>
            <span class={styles.fieldLabel}>Scadenza (TTL)</span>
            <div class={styles.ttlGrid} role="radiogroup" aria-label="Durata token">
              {TTL_PRESETS.map((preset) => {
                const active = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    class={`${styles.ttlBtn} ${active ? styles.ttlBtnActive : ''}`}
                    onClick={() => setPresetId(preset.id)}
                    disabled={createBusy}
                  >
                    <span class={`${styles.ttlLabel} tnum`}>{preset.label}</span>
                    <span class={styles.ttlHint}>{preset.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {createError && (
            <div class={styles.inlineError} role="alert">
              {createError}
            </div>
          )}

          <div class={styles.formSubmitRow}>
            <button type="submit" class={styles.btnPrimary} disabled={createBusy}>
              {createBusy ? 'Generazione in corso…' : 'Genera token one-shot'}
            </button>
          </div>
        </form>

        {/* Elenco token registrati */}
        {sortedTokens.length === 0 ? (
          <div class={styles.emptyBox}>
            <div class="label-tech">CASSAFORTE VUOTA</div>
            <p class={styles.emptyText}>
              Nessun token macchina emesso. Usa il modulo sopra per generare credenziali dedicate a
              script o servizi esterni.
            </p>
          </div>
        ) : (
          <ul class={styles.tokenList}>
            {sortedTokens.map((t) => {
              const lifecycle = getTokenLifecycle(t.expires_at, nowSec);
              const lMeta = LIFECYCLE_META[lifecycle];
              const roleInfo = ROLE_META[t.role === 'operator' ? 'operator' : 'viewer'];
              const isBusy = busyTokenId === t.id;
              const confirmingDelete = confirmDeleteId === t.id;
              const rowErr = tokenRowErrors[t.id];

              return (
                <li
                  key={t.id}
                  class={`${styles.tokenRow} ${lifecycle === 'expired' ? styles.tokenRowExpired : ''}`}
                  style={{ '--accent-token': lMeta.colorVar } as Record<string, string>}
                >
                  <div class={styles.tokenStrip} aria-hidden="true" />

                  <div class={styles.tokenContent}>
                    <div class={styles.tokenTop}>
                      <div class={styles.tokenTitleCluster}>
                        <span class={styles.tokenName}>{t.name}</span>
                        <span class={`${styles.tokenId} tnum`}>#{t.id}</span>
                      </div>

                      <div class={styles.tokenBadges}>
                        <span
                          class={styles.rolePill}
                          style={{
                            color: roleInfo.colorVar,
                            borderColor: roleInfo.colorVar,
                            backgroundColor: roleInfo.dimVar,
                          }}
                        >
                          {t.role.toUpperCase()}
                        </span>
                        <span
                          class={styles.statusPill}
                          style={{
                            color: lMeta.colorVar,
                            borderColor: lMeta.colorVar,
                            backgroundColor: lMeta.dimVar,
                          }}
                        >
                          {lMeta.label}
                        </span>
                      </div>
                    </div>

                    <dl class={styles.tokenStats}>
                      <div class={styles.tokenStatCell}>
                        <dt class="label-tech">CREATO</dt>
                        <dd class="tnum">
                          {fmtDateTime(t.created_at)}
                          {t.created_by && (
                            <span class={`${styles.tokenBy} mono`}> · {t.created_by}</span>
                          )}
                        </dd>
                      </div>

                      <div class={styles.tokenStatCell}>
                        <dt class="label-tech">SCADENZA</dt>
                        <dd class="tnum">{fmtExpiryFull(t.expires_at, nowSec)}</dd>
                      </div>

                      <div class={styles.tokenStatCell}>
                        <dt class="label-tech">ULTIMO USO</dt>
                        <dd class="tnum">
                          {t.last_used != null
                            ? `${fmtAge(Math.max(0, nowSec - t.last_used))} · ${fmtDateTime(t.last_used)}`
                            : 'Mai usato'}
                        </dd>
                      </div>
                    </dl>

                    {!confirmingDelete ? (
                      <div class={styles.tokenFooter}>
                        <button
                          type="button"
                          class={`${styles.microBtn} ${styles.microBtnDanger}`}
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(t.id)}
                        >
                          Revoca token
                        </button>
                      </div>
                    ) : (
                      <div class={styles.confirmStrip} role="alert">
                        <div class={styles.confirmText}>
                          Revocare definitivamente <strong>{t.name}</strong> (<span class="tnum">#{t.id}</span>)?
                          Qualunque client usi questo token riceverà immediatamente <span class="mono">401</span>.
                        </div>
                        <div class={styles.confirmActions}>
                          <button
                            type="button"
                            class={styles.btnDangerSolid}
                            disabled={isBusy}
                            onClick={async () => {
                              await onDeleteToken(t.id);
                              setConfirmDeleteId(null);
                            }}
                          >
                            {isBusy ? 'Revoca in corso…' : 'Conferma revoca'}
                          </button>
                          <button
                            type="button"
                            class={styles.btnGhost}
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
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
      </div>
    </section>
  );
}
