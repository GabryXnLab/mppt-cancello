import type { DeviceParamSchema } from '@/core/api/types';
import { currentRole, hasRequiredRole } from '@/core/auth/store';
import { fmtParamValue, riskColorVar, riskLabel } from '@/core/format';
import { maxRiskClass, orderWriteBatch, requiredRoleForClass } from './controlMeta';
import styles from './DraftDock.module.css';

export interface DirtyParamEntry {
  param: DeviceParamSchema;
  value: number;
}

interface DraftDockProps {
  entries: DirtyParamEntry[];
  settingsAgeS: number | null;
  linkOffline: boolean;
  onResetOne: (key: string) => void;
  onResetAll: () => void;
  onRefreshSettings: () => void;
  onPreparePlan: (steps: ReturnType<typeof orderWriteBatch>) => void;
}

export function DraftDock({
  entries,
  settingsAgeS,
  linkOffline,
  onResetOne,
  onResetAll,
  onRefreshSettings,
  onPreparePlan,
}: DraftDockProps) {
  if (entries.length === 0) return null;

  const maxClass = maxRiskClass(entries.map((e) => e.param.class));
  const accent = riskColorVar(maxClass);
  const reqRole = requiredRoleForClass(maxClass);
  const roleOk = hasRequiredRole(reqRole);
  const settingsTooOld = settingsAgeS !== null && settingsAgeS > 15 * 60;

  const touchesLoad = entries.some(
    (e) =>
      e.param.key === 'output_mode' ||
      (e.param.key === 'cutoff_voltage' &&
        e.param.current !== null &&
        e.value > e.param.current),
  );

  const handlePlan = () => {
    const orderedSteps = orderWriteBatch(entries);
    onPreparePlan(orderedSteps);
  };

  return (
    <aside
      class={styles.dock}
      style={{ '--dock-accent': accent }}
      aria-label="Riepilogo modifiche in bozza"
    >
      <div class={styles.topRow}>
        <div class={styles.summaryLeft}>
          <span class={`${styles.countTitle} tnum`}>
            {entries.length === 1
              ? '1 parametro modificato'
              : `${entries.length} parametri modificati`}
          </span>
          <span class={styles.riskPill} style={{ color: accent, borderColor: accent }}>
            Classe max: {riskLabel(maxClass)}
          </span>
          <span class="mono" style={{ fontSize: '0.7rem', color: 'var(--ink-secondary)' }}>
            Ruolo richiesto: {reqRole}
          </span>
        </div>
      </div>

      <div class={styles.chipsRow}>
        {entries.map(({ param, value }) => (
          <div key={param.key} class={styles.chip}>
            <span class={styles.chipKey}>{param.label.it}:</span>
            <span class={`${styles.chipDelta} tnum`}>
              {fmtParamValue(param.current, param.kind, param.unit, param.values)} →{' '}
              {fmtParamValue(value, param.kind, param.unit, param.values)}
            </span>
            <button
              type="button"
              class={styles.chipRemove}
              onClick={() => onResetOne(param.key)}
              aria-label={`Annulla modifica a ${param.label.it}`}
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      {!roleOk && (
        <div class={styles.warnLine}>
          Permesso insufficiente: il ruolo attuale ({currentRole.value || 'nessuno'}) non può
          pianificare modifiche di classe {riskLabel(maxClass)} (serve {reqRole}).
        </div>
      )}

      {touchesLoad && (
        <div class={styles.warnLine}>
          Attenzione interblocco (`link_power=load`): questa modifica tocca l'uscita LOAD e verrà
          verificata/rifiutata dalla guardia del backend.
        </div>
      )}

      {settingsTooOld && (
        <div class={styles.warnLine}>
          <span>Impostazioni B2 più vecchie di 15 min: la guardia richiede una rilettura prima di scrivere.</span>
          {hasRequiredRole('operator') && (
            <button type="button" class={styles.warnLinkBtn} onClick={onRefreshSettings}>
              Rileggi ora
            </button>
          )}
        </div>
      )}

      {linkOffline && (
        <div class={styles.warnLine}>
          Collegamento Elfin non online: l'applicazione del piano fallirà finché il sito non torna online.
        </div>
      )}

      <div class={styles.actionsRow}>
        <button type="button" class={styles.btnSecondary} onClick={onResetAll}>
          Annulla modifiche
        </button>
        <button
          type="button"
          class={styles.btnPrimary}
          disabled={!roleOk}
          onClick={handlePlan}
        >
          Prepara piano ({entries.length})
        </button>
      </div>
    </aside>
  );
}
