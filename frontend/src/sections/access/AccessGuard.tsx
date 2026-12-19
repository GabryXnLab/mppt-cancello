import { authMe, authMode, currentRole } from '@/core/auth/store';
import { navigate } from '@/core/router';
import { ROLE_META, normalizeRole } from './accessData';
import styles from './AccessSection.module.css';

export function AccessGuard() {
  const me = authMe.value;
  const role = currentRole.value;
  const roleInfo = role ? ROLE_META[normalizeRole(role)] : null;
  const identityLabel = me?.name || me?.sub || 'Sessione attiva';
  const modeLabel =
    authMode.value === 'demo'
      ? 'Token demo'
      : authMode.value === 'hestia'
        ? 'Account Hestia'
        : authMode.value === 'token'
          ? 'Token macchina'
          : 'Sconosciuta';

  return (
    <div class={styles.guardShell}>
      <div class={styles.guardFrame}>
        <div class={styles.crossTopLeft} aria-hidden="true" />
        <div class={styles.crossTopRight} aria-hidden="true" />

        <div class={styles.guardHeader}>
          <div class={styles.guardTitleRow}>
            <span class={styles.guardLockBadge} aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="4" y="11" width="16" height="9" rx="1.5" />
                <path d="M8 11V7a4 4 0 018 0v4" />
              </svg>
            </span>
            <div>
              <div class="label-tech">ACCESSI · GUARDIA RUOLO</div>
              <h1 class={styles.guardTitle}>Sezione riservata agli amministratori</h1>
            </div>
          </div>
          <p class={styles.guardLead}>
            La gestione dei membri Hestia e della cassaforte token macchina richiede il privilegio{' '}
            <span class="mono" style={{ color: 'var(--risk-danger)' }}>admin</span>. Con la sessione
            attuale non vengono eseguite richieste alle API protette.
          </p>
        </div>

        <div class={styles.guardIdentityGrid}>
          <div class={styles.guardCell}>
            <span class="label-tech">IDENTITÀ CORRENTE</span>
            <span class={`${styles.guardValue} mono`}>{identityLabel}</span>
            {me?.sub && me.name && me.sub !== me.name && (
              <span class={`${styles.guardSubMeta} mono`}>{me.sub}</span>
            )}
          </div>

          <div class={styles.guardCell}>
            <span class="label-tech">RUOLO ATTUALE</span>
            <div class={styles.guardRoleRow}>
              <span
                class={styles.rolePill}
                style={{
                  color: roleInfo ? roleInfo.colorVar : 'var(--ink-secondary)',
                  borderColor: roleInfo ? roleInfo.colorVar : 'var(--line-strong)',
                  backgroundColor: roleInfo ? roleInfo.dimVar : 'transparent',
                }}
              >
                {role ? role.toUpperCase() : 'NESSUN RUOLO'}
              </span>
              <span class={styles.guardModeText}>{modeLabel}</span>
            </div>
            {roleInfo && <span class={styles.guardSubMeta}>{roleInfo.scope}</span>}
          </div>

          <div class={styles.guardCell}>
            <span class="label-tech">TIPO E LIVELLO MFA</span>
            <span class={`${styles.guardValue} tnum`}>
              {me?.kind === 'token' ? 'Token macchina' : 'Utente Hestia'}
              {me?.aal ? ` · ${me.aal.toUpperCase()}` : ''}
            </span>
            <span class={styles.guardSubMeta}>
              {me?.kind === 'token'
                ? 'I token macchina possono avere al massimo ruolo operator.'
                : 'Il ruolo effettivo è assegnato nella tabella membri di mpptd.'}
            </span>
          </div>
        </div>

        <div class={styles.guardCapabilities}>
          <div class="label-tech">CAPACITÀ PROTETTE IN QUESTA SEZIONE</div>
          <ul class={styles.guardList}>
            <li>
              <span class={styles.guardListKey}>Hestia Project Admin</span>
              <span>Creazione nuovi utenti con password provvisoria one-shot, elenco account e blocco/sblocco (richiede aal2).</span>
            </li>
            <li>
              <span class={styles.guardListKey}>GET / PUT /members</span>
              <span>Elenco utenti Hestia, assegnazione o cambio ruolo, revoca accesso.</span>
            </li>
            <li>
              <span class={styles.guardListKey}>GET / POST / DELETE /tokens</span>
              <span>Emissione token macchina (viewer/operator) con segreto one-shot e revoca immediata.</span>
            </li>
            <li>
              <span class={styles.guardListKey}>Privilegio admin</span>
              <span>Assegnazione di nuovi amministratori e protezioni sul sub di configurazione.</span>
            </li>
          </ul>
        </div>

        <div class={styles.guardFooter}>
          <button
            type="button"
            class={styles.btnPrimary}
            onClick={() => navigate('/accesso')}
          >
            Cambia sessione o accedi come admin
          </button>
          <span class={styles.guardFootnote}>
            In modalità demo il token predefinito è <span class="mono">operator</span>: per
            un’anteprima della sezione apri <span class="mono">?__state=admin</span>.
          </span>
        </div>
      </div>
    </div>
  );
}
