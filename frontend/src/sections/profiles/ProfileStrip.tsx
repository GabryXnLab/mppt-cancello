import type { Schemas } from '@/core/api/types';
import { riskColorVar } from '@/core/format';
import { formatProfileTimestamp, maxRiskClass, normalizeRiskClass } from './profileMeta';
import styles from './ProfilesSection.module.css';

interface ProfileStripProps {
  profiles: Schemas['Profile'][];
  selectedId: string;
  onSelect: (id: string) => void;
}

export function ProfileStrip({ profiles, selectedId, onSelect }: ProfileStripProps) {
  return (
    <div class={styles.stripWrap}>
      <div class={styles.stripHead}>
        <span class={`label-tech ${styles.stripLabel}`}>CATALOGO PROFILI ({profiles.length})</span>
        <span class={styles.stripHint}>← scorri →</span>
      </div>

      <div class={styles.stripTrack} role="tablist" aria-label="Selettore profili di configurazione">
        {profiles.map((p) => {
          const active = p.id === selectedId;
          const isBaseline = p.builtin;
          const hasDiff = Array.isArray(p.diff);
          const diffCount = hasDiff ? p.diff!.length : null;
          const topRisk =
            hasDiff && p.diff!.length > 0
              ? maxRiskClass(p.diff!.map((d) => normalizeRiskClass(d.class)))
              : null;

          const deltaBadgeColor =
            diffCount === null
              ? 'var(--risk-caution)'
              : diffCount === 0
                ? 'var(--energy-float)'
                : riskColorVar(topRisk || 'caution');

          const keysCount = Object.keys(p.values || {}).length;

          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={active}
              class={`${styles.profileCard} ${isBaseline ? styles.profileCardMilestone : ''} ${
                active ? styles.profileCardActive : ''
              }`}
              onClick={() => onSelect(p.id)}
            >
              <div class={styles.cardTopRow}>
                {isBaseline ? (
                  <span class={styles.milestoneTag}>◆ PIETRA MILIARE · SOLA LETTURA</span>
                ) : (
                  <span class={`${styles.slugTag} mono`}>{p.id}</span>
                )}
                <span
                  class={`${styles.deltaCountPill} tnum`}
                  style={{
                    color: deltaBadgeColor,
                    borderColor: deltaBadgeColor,
                  }}
                >
                  {diffCount === null ? 'B2 N/D' : diffCount === 0 ? '0 Δ · ALLINEATO' : `${diffCount} Δ`}
                </span>
              </div>

              <div class={styles.cardTitle}>{p.name}</div>

              <div class={styles.cardMetaRow}>
                <span class={`${styles.cardMetaItem} tnum`}>{formatProfileTimestamp(p.updated_at)}</span>
                <span class={styles.cardMetaSep}>·</span>
                <span class={styles.cardMetaItem}>{p.updated_by || 'sconosciuto'}</span>
                <span class={styles.cardMetaSep}>·</span>
                <span class={`${styles.cardMetaItem} tnum`}>{keysCount} param.</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
