import type { DeviceSchemaResponse, Schemas } from '@/core/api/types';
import { fmtDuration, phaseColorVar, phaseLabel, riskColorVar, riskLabel } from '@/core/format';
import { appState, isStale, metaInfo } from '@/core/state/store';
import {
  detectPermissionMismatches,
  formatBitName,
  formatOpSymbol,
  formatWriteValue,
  getCommandLabel,
  getParamMeta,
  PRIORITY_META,
  readSampleBit,
  readSampleSeries,
  SERIES_META,
  STATUS_BYTE_META,
  summarizeCondition,
  TRIGGER_TYPES,
  type Condition,
  type Rule,
  type RuleAction,
} from './ruleMeta';
import styles from './RuleNodeGraph.module.css';

interface RuleNodeGraphProps {
  rule: Rule;
  schema?: DeviceSchemaResponse | null;
}

function evalConditionLive(
  cond: Condition,
  sample: Schemas['Sample'] | null | undefined,
  phase: Schemas['Phase'] | null | undefined,
): boolean | null {
  if (!sample) return null;
  switch (cond.type) {
    case 'series': {
      const val = readSampleSeries(sample, cond.series);
      switch (cond.op) {
        case '<':
          return val < cond.value;
        case '<=':
          return val <= cond.value;
        case '>':
          return val > cond.value;
        case '>=':
          return val >= cond.value;
      }
    }
    case 'phase':
      return phase ? cond.phases.includes(phase) : null;
    case 'bit': {
      const bitOn = readSampleBit(sample, cond.byte, cond.bit);
      return bitOn === (cond.set !== false);
    }
    case 'hours': {
      const hour = new Date().getHours();
      return cond.from <= cond.to
        ? hour >= cond.from && hour < cond.to
        : hour >= cond.from || hour < cond.to;
    }
  }
}

function renderActionCard(
  action: RuleAction,
  index: number,
  isLevelTrigger: boolean,
  schema?: DeviceSchemaResponse | null,
) {
  let borderColor = 'var(--ink-secondary)';
  let typeTag = 'AZIONE';
  let title = '';
  let body = '';

  if (action.type === 'notify') {
    const prio = PRIORITY_META[action.priority ?? 'default'];
    borderColor = prio.colorVar;
    typeTag = `NOTIFICA · ${prio.label.toUpperCase()}`;
    title = action.title || 'Notifica senza titolo';
    body = action.body || (isLevelTrigger ? 'Include notifica automatica al rientro del trigger.' : '');
  } else if (action.type === 'command') {
    const info = getCommandLabel(action.key, schema);
    borderColor = riskColorVar(info.risk);
    typeTag = `COMANDO · ${riskLabel(info.risk).toUpperCase()}`;
    title = `${info.label} (${action.key})`;
    body = action.duration_s
      ? `Durata a tempo: ${fmtDuration(action.duration_s)} (poi ritorna automaticamente).`
      : 'Comando istantaneo al regolatore.';
  } else if (action.type === 'write') {
    const meta = getParamMeta(action.key, schema);
    borderColor = 'var(--risk-danger)';
    typeTag = 'SCRITTURA B2';
    title = `${meta.label} (${action.key})`;
    body = `Nuovo valore: ${formatWriteValue(action.key, action.value, schema)} (raw ${action.value}).`;
  } else if (action.type === 'macro') {
    borderColor = 'var(--energy-absorb)';
    typeTag = 'MACRO';
    title = `Avvia macro "${action.name}"`;
    body = 'Esegue i passi della macro utilizzando i permessi di questa regola.';
  } else if (action.type === 'pause') {
    borderColor = 'var(--risk-caution)';
    typeTag = 'PAUSA GLOBALE';
    title = `Sospende automazioni per ${fmtDuration(action.duration_s)}`;
    body = 'Blocca comandi e scritture delle altre regole fino alla scadenza.';
  }

  return (
    <div key={index} class={styles.actionCard} style={{ borderLeftColor: borderColor }}>
      <div class={styles.actionTop}>
        <span class={styles.subTag}>A{index + 1} · {typeTag}</span>
      </div>
      <div class={styles.actionTitle}>{title}</div>
      {body && <p class={styles.actionBody}>{body}</p>}
    </div>
  );
}

function LiveTriggerPill({ trigger }: { trigger: Rule['trigger'] }) {
  const sample = appState.value?.sample;
  const phase = appState.value?.derived?.phase;
  const stale = isStale.value;
  if (!sample) return null;

  let text: string | null = null;
  if (trigger.type === 'threshold') {
    const meta = SERIES_META[trigger.series];
    text = `Ora: ${meta.format(readSampleSeries(sample, trigger.series))}`;
  } else if (trigger.type === 'bit') {
    const bitVal = readSampleBit(sample, trigger.byte, trigger.bit);
    text = `Ora bit ${trigger.bit}: ${bitVal ? '1' : '0'}`;
  } else if (trigger.type === 'phase' && phase) {
    text = `Fase ora: ${phaseLabel(phase)}`;
  }
  if (!text) return null;
  return (
    <span class={`${styles.livePill} tnum ${stale ? styles.livePillStale : ''}`}>
      {text} {stale ? '· STALE' : ''}
    </span>
  );
}

function LiveConditionPill({ cond }: { cond: Condition }) {
  const sample = appState.value?.sample;
  const phase = appState.value?.derived?.phase;
  const stale = isStale.value;
  const holds = evalConditionLive(cond, sample, phase);
  if (holds === null) return null;
  return (
    <span
      class={`${styles.livePill} ${
        stale
          ? styles.livePillStale
          : holds
            ? styles.livePillOk
            : styles.livePillFalse
      }`}
    >
      {holds ? 'VERA ORA' : 'FALSA ORA'}
      {stale ? ' · STALE' : ''}
    </span>
  );
}

export function RuleNodeGraph({ rule, schema }: RuleNodeGraphProps) {
  const tz = metaInfo.value?.tz || 'Europe/Rome';

  const triggerMeta = TRIGGER_TYPES.find((t) => t.type === rule.trigger.type);
  const isLevel = triggerMeta?.mode === 'LIVELLO';
  const permMismatches = detectPermissionMismatches(rule);

  const renderTriggerBody = () => {
    const trg = rule.trigger;
    if (trg.type === 'threshold') {
      const s = SERIES_META[trg.series];
      return (
        <div class={styles.specGrid}>
          <div class={styles.specCell}>
            <span class="label-tech">SERIE</span>
            <span class={styles.specVal}>{s.label}</span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">SOGLIA</span>
            <span class={`${styles.specVal} tnum`}>
              {formatOpSymbol(trg.op)} {s.format(trg.value)}
            </span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">RIENTRO (ISTERESI)</span>
            <span class={`${styles.specVal} tnum`}>
              {trg.reset != null ? s.format(trg.reset) : 'Diretto'}
            </span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">PERMANENZA</span>
            <span class={`${styles.specVal} tnum`}>
              {trg.for_s && trg.for_s > 0 ? fmtDuration(trg.for_s) : 'Immediata'}
            </span>
          </div>
        </div>
      );
    }

    if (trg.type === 'bit') {
      return (
        <div class={styles.specGrid}>
          <div class={styles.specCell}>
            <span class="label-tech">REGISTRO B3</span>
            <span class={styles.specVal}>{STATUS_BYTE_META[trg.byte].shortLabel}</span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">BIT</span>
            <span class={`${styles.specVal} tnum`}>{formatBitName(trg.byte, trg.bit)}</span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">STATO ATTESO</span>
            <span class={`${styles.specVal} tnum`}>{trg.set === false ? '0 (Spento)' : '1 (Attivo)'}</span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">PERMANENZA</span>
            <span class={`${styles.specVal} tnum`}>
              {trg.for_s && trg.for_s > 0 ? fmtDuration(trg.for_s) : 'Immediata'}
            </span>
          </div>
        </div>
      );
    }

    if (trg.type === 'phase') {
      return (
        <div class={styles.phaseFlow}>
          <span class={styles.phaseChip}>
            <span
              class={styles.phaseDot}
              style={{ backgroundColor: trg.from ? phaseColorVar(trg.from) : 'var(--ink-muted)' }}
            />
            <span>Da: {trg.from ? phaseLabel(trg.from) : 'Qualsiasi fase'}</span>
          </span>
          <span class={styles.arrowGlyph}>──▶</span>
          <span class={styles.phaseChip}>
            <span
              class={styles.phaseDot}
              style={{ backgroundColor: trg.to ? phaseColorVar(trg.to) : 'var(--ink-muted)' }}
            />
            <span>A: {trg.to ? phaseLabel(trg.to) : 'Qualsiasi fase'}</span>
          </span>
        </div>
      );
    }

    if (trg.type === 'no_data') {
      return (
        <div class={styles.specGrid}>
          <div class={styles.specCell}>
            <span class="label-tech">SILENZIO TELEMETRIA</span>
            <span class={`${styles.specVal} tnum`}>{fmtDuration(trg.for_s)}</span>
          </div>
          <div class={styles.specCell}>
            <span class="label-tech">RIENTRO</span>
            <span class={styles.specVal}>Al primo campione valido</span>
          </div>
        </div>
      );
    }

    if (trg.type === 'cron') {
      return (
        <>
          <div class={styles.codeBox}>
            <span>{trg.cron}</span>
            <span class="label-tech">FUSO: {tz}</span>
          </div>
          <p class={styles.mutedNote}>
            Formato 5 campi (minuto · ora · giorno · mese · giorno-settimana). Scatta al più una volta per minuto.
          </p>
        </>
      );
    }

    return (
      <>
        <div class={styles.codeBox}>
          <span>{trg.name}</span>
          <span class="label-tech">PATTERN EVENTO</span>
        </div>
        <p class={styles.mutedNote}>
          {trg.name.endsWith('*')
            ? `Corrisponde a tutti gli eventi che iniziano con "${trg.name.slice(0, -1)}".`
            : 'Scatta istantaneamente quando il motore registra questo evento.'}
        </p>
      </>
    );
  };

  const conditions = rule.conditions ?? [];
  const perms = rule.permissions ?? {};

  return (
    <div class={styles.graph}>
      {/* NODO 01: TRIGGER */}
      <div class={`${styles.node} ${styles.nodeTrigger}`}>
        <div class={styles.nodeHead}>
          <div class={styles.nodeTitleWrap}>
            <span class={styles.nodeIndex}>01 · TRIGGER</span>
            <span class={styles.nodeTitle}>{triggerMeta?.label ?? rule.trigger.type}</span>
          </div>
          <div class={styles.nodeTitleWrap}>
            <LiveTriggerPill trigger={rule.trigger} />
            <span class={styles.modeTag}>{triggerMeta?.mode ?? 'EVENTO'}</span>
          </div>
        </div>
        {renderTriggerBody()}
      </div>

      {/* NODO 02: CONDIZIONI */}
      {conditions.length === 0 ? (
        <div class={`${styles.node} ${styles.nodeCondition} ${styles.nodeDashed}`}>
          <div class={styles.nodeHead}>
            <div class={styles.nodeTitleWrap}>
              <span class={styles.nodeIndex}>02 · CONDIZIONI</span>
              <span class={styles.mutedNote}>Nessun filtro aggiuntivo — valuta sempre al trigger</span>
            </div>
          </div>
        </div>
      ) : (
        <div class={`${styles.node} ${styles.nodeCondition}`}>
          <div class={styles.nodeHead}>
            <div class={styles.nodeTitleWrap}>
              <span class={styles.nodeIndex}>02 · CONDIZIONI ({conditions.length} in AND)</span>
            </div>
          </div>
          <div class={styles.subList}>
            {conditions.map((c, idx) => (
              <div key={idx} class={styles.subRow}>
                <div class={styles.subLeft}>
                  <span class={styles.subTag}>C{idx + 1}</span>
                  <span class={styles.subText}>{summarizeCondition(c)}</span>
                </div>
                <LiveConditionPill cond={c} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* NODO 03: AZIONI */}
      <div class={`${styles.node} ${styles.nodeAction}`}>
        <div class={styles.nodeHead}>
          <div class={styles.nodeTitleWrap}>
            <span class={styles.nodeIndex}>03 · AZIONI ({rule.actions.length})</span>
          </div>
        </div>
        <div class={styles.subList}>
          {rule.actions.map((a, idx) => renderActionCard(a, idx, isLevel, schema))}
        </div>
      </div>

      {/* NODO 04: COOLDOWN & PERMESSI */}
      <div class={`${styles.node} ${styles.nodeGuard}`}>
        <div class={styles.nodeHead}>
          <div class={styles.nodeTitleWrap}>
            <span class={styles.nodeIndex}>04 · COOLDOWN & PERMESSI</span>
          </div>
          <span class={`${styles.livePill} tnum`}>
            Cooldown: {rule.cooldown_s && rule.cooldown_s > 0 ? fmtDuration(rule.cooldown_s) : '0 s (nessuno)'}
          </span>
        </div>

        <div class={styles.permRow}>
          <div class={`${styles.permItem} ${perms.may_command ? styles.permItemOn : ''}`}>
            <span>may_command</span>
            <span class={styles.permVal}>{perms.may_command ? 'SÌ' : 'NO'}</span>
          </div>
          <div class={`${styles.permItem} ${perms.may_write ? styles.permItemOn : ''}`}>
            <span>may_write</span>
            <span class={styles.permVal}>{perms.may_write ? 'SÌ' : 'NO'}</span>
          </div>
          <div class={`${styles.permItem} ${perms.may_touch_load ? styles.permItemCritical : ''}`}>
            <span>may_touch_load</span>
            <span class={styles.permVal}>{perms.may_touch_load ? 'SÌ' : 'NO'}</span>
          </div>
        </div>

        {permMismatches.length > 0 && (
          <div class={styles.warnList}>
            {permMismatches.map((w, i) => (
              <div key={i} class={styles.warnItem}>{w}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
