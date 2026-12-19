import { riskColorVar } from '@/core/format';
import {
  type ActionClassFilter,
  type ActionKindFilter,
  type ActionPeriodFilter,
  type ActionStateFilter,
  type ActorCategory,
  getOutcomeMeta,
} from './actionsData';
import styles from './ActionsLogSection.module.css';

interface AuditFilterTapeProps {
  kind: ActionKindFilter;
  onKindChange: (v: ActionKindFilter) => void;
  state: ActionStateFilter;
  onStateChange: (v: ActionStateFilter) => void;
  riskClass: ActionClassFilter;
  onRiskClassChange: (v: ActionClassFilter) => void;
  actor: ActorCategory;
  onActorChange: (v: ActorCategory) => void;
  distinctActors: Array<{ raw: string; label: string }>;
  period: ActionPeriodFilter;
  onPeriodChange: (v: ActionPeriodFilter) => void;
  search: string;
  onSearchChange: (v: string) => void;
  limit: number;
  onLimitChange: (v: number) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
}

const KIND_OPTIONS: Array<{ id: ActionKindFilter; label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'command', label: 'Comandi' },
  { id: 'write', label: 'Scritture' },
  { id: 'clock', label: 'Orologio' },
  { id: 'raw', label: 'RAW' },
];

const STATE_OPTIONS: Array<{ id: ActionStateFilter; label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'applied', label: 'Applicata' },
  { id: 'unverified', label: 'Non verif.' },
  { id: 'rejected', label: 'Rifiutata' },
  { id: 'failed', label: 'Fallita' },
  { id: 'skipped', label: 'Saltata' },
];

const CLASS_OPTIONS: Array<{ id: ActionClassFilter; label: string }> = [
  { id: 'all', label: 'Tutte' },
  { id: 'safe', label: 'Sicuro' },
  { id: 'caution', label: 'Cautela' },
  { id: 'danger', label: 'Pericolo' },
  { id: 'critical', label: 'Critico' },
];

const PERIOD_OPTIONS: Array<{ id: ActionPeriodFilter; label: string }> = [
  { id: '24h', label: '24h' },
  { id: '7g', label: '7g' },
  { id: '30g', label: '30g' },
  { id: 'all', label: 'Tutti' },
];

export function AuditFilterTape({
  kind,
  onKindChange,
  state,
  onStateChange,
  riskClass,
  onRiskClassChange,
  actor,
  onActorChange,
  distinctActors,
  period,
  onPeriodChange,
  search,
  onSearchChange,
  limit,
  onLimitChange,
  hasActiveFilters,
  onResetFilters,
}: AuditFilterTapeProps) {
  return (
    <section class={styles.filterMatrix} aria-label="Filtri registro azioni">
      {/* Riga 1: Ricerca + Autore + Periodo + Limite */}
      <div class={styles.filterTopRow}>
        <div class={styles.searchWrap}>
          <label class="sr-only" for="actions-search-input">
            Cerca nel registro azioni
          </label>
          <input
            id="actions-search-input"
            type="search"
            class={styles.searchInput}
            placeholder="Cerca chiave, piano, attore, hex…"
            value={search}
            onInput={(e) => onSearchChange((e.target as HTMLInputElement).value)}
          />
          {search && (
            <button
              type="button"
              class={styles.searchClearBtn}
              onClick={() => onSearchChange('')}
              aria-label="Svuota ricerca"
            >
              ✕
            </button>
          )}
        </div>

        <div class={styles.selectCluster}>
          <div class={styles.selectField}>
            <label class="label-tech" for="actions-actor-select">
              AUTORE
            </label>
            <select
              id="actions-actor-select"
              class={styles.selectControl}
              value={actor}
              onChange={(e) =>
                onActorChange((e.target as HTMLSelectElement).value as ActorCategory)
              }
            >
              <option value="all">Tutti gli autori</option>
              <option value="human">Utenti e token</option>
              <option value="rule">Regole automatiche</option>
              <option value="flow">Macro e script</option>
              <option value="system">Sistema (timed / Iris)</option>
              {distinctActors.length > 0 && (
                <optgroup label="Attori presenti nel nastro">
                  {distinctActors.map((a) => (
                    <option key={a.raw} value={`exact:${a.raw}`}>
                      {a.label} ({a.raw})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          <div class={styles.selectField}>
            <label class="label-tech" for="actions-limit-select">
              RIGHE MAX
            </label>
            <select
              id="actions-limit-select"
              class={`${styles.selectControl} tnum`}
              value={String(limit)}
              onChange={(e) => onLimitChange(Number((e.target as HTMLSelectElement).value))}
            >
              <option value="50">50</option>
              <option value="100">100</option>
              <option value="200">200</option>
            </select>
          </div>
        </div>
      </div>

      {/* Riga 2: Tipo (server), Esito (server), Classe (client), Periodo (client) */}
      <div class={styles.filterPillsRow}>
        <div class={styles.filterFacet}>
          <span class="label-tech">TIPO</span>
          <div class={styles.pillStrip} role="group" aria-label="Filtro per tipo">
            {KIND_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                class={`${styles.pillBtn} ${kind === opt.id ? styles.pillBtnActive : ''}`}
                onClick={() => onKindChange(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div class={styles.filterFacet}>
          <span class="label-tech">ESITO</span>
          <div class={styles.pillStrip} role="group" aria-label="Filtro per esito">
            {STATE_OPTIONS.map((opt) => {
              const active = state === opt.id;
              const toneColor = opt.id !== 'all' ? getOutcomeMeta(opt.id).colorVar : undefined;
              return (
                <button
                  key={opt.id}
                  type="button"
                  class={`${styles.pillBtn} ${active ? styles.pillBtnActive : ''}`}
                  style={
                    active && toneColor
                      ? { borderColor: toneColor, color: toneColor }
                      : undefined
                  }
                  onClick={() => onStateChange(opt.id)}
                >
                  {opt.id !== 'all' && (
                    <span
                      class={styles.pillDot}
                      style={{ backgroundColor: toneColor }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div class={styles.filterFacet}>
          <span class="label-tech">CLASSE</span>
          <div class={styles.pillStrip} role="group" aria-label="Filtro per classe di rischio">
            {CLASS_OPTIONS.map((opt) => {
              const active = riskClass === opt.id;
              const toneColor = opt.id !== 'all' ? riskColorVar(opt.id) : undefined;
              return (
                <button
                  key={opt.id}
                  type="button"
                  class={`${styles.pillBtn} ${active ? styles.pillBtnActive : ''}`}
                  style={
                    active && toneColor
                      ? { borderColor: toneColor, color: toneColor }
                      : undefined
                  }
                  onClick={() => onRiskClassChange(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div class={styles.filterFacet}>
          <span class="label-tech">PERIODO</span>
          <div class={styles.pillStrip} role="group" aria-label="Filtro per periodo">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                class={`${styles.pillBtn} ${period === opt.id ? styles.pillBtnActive : ''} tnum`}
                onClick={() => onPeriodChange(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {hasActiveFilters && (
          <button type="button" class={styles.resetFiltersBtn} onClick={onResetFilters}>
            Azzera filtri
          </button>
        )}
      </div>
    </section>
  );
}
