import { useEffect, useState } from 'preact/hooks';
import { ApiError, getTimedActions } from '@/core/api/client';
import type { DeviceCommandSchema, Schemas, TimedAction } from '@/core/api/types';
import { isAdmin, isOperator } from '@/core/auth/store';
import { fmtDuration, fmtTime, riskColorVar, riskLabel } from '@/core/format';
import { openPlanFromSteps } from '@/core/plan/engine';
import { isChargeBlocked, isLoadOn } from '@/core/state/bits';
import { appState, nowSec } from '@/core/state/store';
import styles from './CommandsDeck.module.css';

interface CommandsDeckProps {
  commands: DeviceCommandSchema[];
  schemaReady: boolean;
  onActionDone: () => void;
}

const FALLBACK_COMMANDS: DeviceCommandSchema[] = [
  {
    action: 1,
    key: 'allow_charge',
    class: 'safe',
    timed_only: false,
    label: { it: 'Consenti la carica', en: 'Allow charging' },
    note: '',
  },
  {
    action: 2,
    key: 'block_charge',
    class: 'danger',
    timed_only: true,
    label: { it: 'Blocca la carica', en: 'Block charging' },
    note: 'Solo a tempo: alla scadenza parte C0 01.',
  },
  {
    action: 3,
    key: 'load_on',
    class: 'critical',
    timed_only: false,
    label: { it: "Accendi l'uscita DC", en: 'Switch DC output on' },
    note: 'Agisce solo con modalità uscita 4 (ipotesi del PDF, non provato).',
  },
  {
    action: 4,
    key: 'load_off',
    class: 'critical',
    timed_only: true,
    label: { it: "Spegni l'uscita DC", en: 'Switch DC output off' },
    note: 'Solo a tempo; agisce solo con modalità uscita 4 (non provato).',
  },
  {
    action: 5,
    key: 'silence_buzzer',
    class: 'safe',
    timed_only: false,
    label: { it: 'Silenzia il cicalino', en: 'Silence buzzer' },
    note: 'Ritorna con un nuovo guasto.',
  },
  {
    action: 6,
    key: 'backlight',
    class: 'safe',
    timed_only: false,
    label: { it: 'Retroilluminazione', en: 'Backlight' },
    note: 'Si spegne dopo 1 minuto.',
  },
];

const BLOCK_PRESETS = [
  { id: '15m', label: '15 min', seconds: 900 },
  { id: '30m', label: '30 min', seconds: 1800 },
  { id: '1h', label: '1 ora', seconds: 3600 },
  { id: '2h', label: '2 ore', seconds: 7200 },
] as const;

type TimedFetchState =
  | { status: 'loading' }
  | { status: 'unavailable_404' }
  | { status: 'ready'; items: TimedAction[] }
  | { status: 'error'; message: string };

export function CommandsDeck({ commands, schemaReady, onActionDone }: CommandsDeckProps) {
  const effectiveCommands = commands.length > 0 ? commands : FALLBACK_COMMANDS;
  const byKey = new Map(effectiveCommands.map((c) => [c.key, c]));

  const [timedState, setTimedState] = useState<TimedFetchState>({ status: 'loading' });
  const [preset, setPreset] = useState<string>('15m');
  const [customMin, setCustomMin] = useState<string>('45');

  const fetchTimed = async () => {
    try {
      const res = await getTimedActions();
      setTimedState({ status: 'ready', items: res.items || [] });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setTimedState({ status: 'unavailable_404' });
        return;
      }
      setTimedState({
        status: 'error',
        message: err instanceof ApiError ? err.detail : 'Impossibile leggere azioni a tempo',
      });
    }
  };

  useEffect(() => {
    void fetchTimed();
  }, []);

  const stateTimed = (appState.value as (Schemas['State'] & { timed?: TimedAction[] }) | null)?.timed;
  const activeTimedItems: TimedAction[] | null =
    timedState.status === 'ready'
      ? timedState.items
      : Array.isArray(stateTimed)
        ? stateTimed
        : null;

  const canOp = isOperator.value;
  const canAdm = isAdmin.value;
  const sample = appState.value?.sample;
  const derived = appState.value?.derived;
  const chargeBlocked = isChargeBlocked(sample);
  const loadOn = isLoadOn(sample);

  const selectedDurationS = (() => {
    if (preset === 'custom') {
      const m = Math.max(1, Math.min(1440, Math.round(Number(customMin) || 1)));
      return m * 60;
    }
    return BLOCK_PRESETS.find((p) => p.id === preset)?.seconds ?? 900;
  })();

  const runCommand = (cmd: DeviceCommandSchema, duration_s?: number) => {
    const step: Schemas['StepBody'] =
      duration_s != null
        ? { type: 'command', key: cmd.key, duration_s }
        : { type: 'command', key: cmd.key };
    void openPlanFromSteps([step], {
      title: cmd.label.it,
      subtitle:
        duration_s != null
          ? `Comando C0 0x${cmd.action.toString(16).padStart(2, '0')} a tempo (${fmtDuration(duration_s)})`
          : `Comando diretto C0 0x${cmd.action.toString(16).padStart(2, '0')}`,
      onDone: () => {
        onActionDone();
        void fetchTimed();
      },
    });
  };

  const allowCmd = byKey.get('allow_charge');
  const backlightCmd = byKey.get('backlight');
  const buzzerCmd = byKey.get('silence_buzzer');
  const blockCmd = byKey.get('block_charge');
  const loadOffCmd = byKey.get('load_off');
  const loadOnCmd = byKey.get('load_on');

  const safeCommands = [allowCmd, backlightCmd, buzzerCmd].filter(
    (c): c is DeviceCommandSchema => Boolean(c),
  );
  const knownKeys = new Set([
    'allow_charge',
    'backlight',
    'silence_buzzer',
    'block_charge',
    'load_off',
    'load_on',
  ]);
  const extraCommands = effectiveCommands.filter((c) => !knownKeys.has(c.key));

  const driftS = derived?.clock_drift_s;

  return (
    <div class={styles.deck}>
      {!schemaReady && (
        <div class={styles.timedPendingBox}>
          <strong>Schema non ancora disponibile:</strong> finché il regolatore non risponde al B2, i
          comandi restano disabilitati perché il server pianifica le azioni solo con impostazioni note.
        </div>
      )}

      {/* 1. Azioni a tempo in corso (be-77) */}
      <section class={styles.sectionBlock}>
        <div class={styles.sectionHead}>
          <div>
            <span class="label-tech">TIMER SUL SERVER · BE-77</span>
            <h3 class={styles.sectionTitle}>Azioni a tempo in corso</h3>
          </div>
          <button
            type="button"
            class={styles.miniRefresh}
            onClick={() => void fetchTimed()}
          >
            Aggiorna timer
          </button>
        </div>

        {timedState.status === 'loading' && !activeTimedItems && (
          <div class={styles.timedEmpty}>Controllo azioni a tempo attive…</div>
        )}

        {timedState.status === 'unavailable_404' && !activeTimedItems && (
          <div class={styles.timedPendingBox}>
            <span>
              <strong>⏳ Endpoint <code>GET /timed</code> in arrivo (be-77):</strong> il backend non espone
              ancora la lista dei timer attivi (404).
            </span>
            <span>
              I comandi a tempo come <code>block_charge</code> sono comunque gestiti in persistenza dal
              server e riportano il regolatore allo stato iniziale alla scadenza.
            </span>
          </div>
        )}

        {timedState.status === 'error' && !activeTimedItems && (
          <div class={styles.timedPendingBox}>{timedState.message}</div>
        )}

        {activeTimedItems && activeTimedItems.length === 0 && (
          <div class={styles.timedEmpty}>Nessuna azione a tempo attiva sul regolatore.</div>
        )}

        {activeTimedItems && activeTimedItems.length > 0 && (
          <div class={styles.timedList}>
            {activeTimedItems.map((item) => {
              const total = Math.max(1, item.expires_at - item.started_at);
              const remaining = Math.max(0, item.expires_at - nowSec.value);
              const ratio = Math.max(0, Math.min(1, remaining / total));
              const cmdLabel = byKey.get(item.key)?.label.it || item.key;

              return (
                <div key={item.id} class={styles.timedRow}>
                  <div class={styles.timedTop}>
                    <span class={styles.timedKey}>{cmdLabel}</span>
                    <span class={`${styles.timedCountdown} tnum`}>
                      {remaining > 0 ? `Mancano ${fmtDuration(remaining)}` : 'In scadenza…'}
                    </span>
                  </div>
                  <div class={styles.progressTrack} aria-hidden="true">
                    <div
                      class={styles.progressBar}
                      style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
                    />
                  </div>
                  <div class={`${styles.timedMeta} tnum`}>
                    <span>Avviata: {fmtTime(item.started_at)}</span>
                    <span>
                      Scadenza: {fmtTime(item.expires_at)}
                      {item.restore_key ? ` · Ripristino: ${item.restore_key}` : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Comandi tattili safe (operator) */}
      <section class={styles.sectionBlock}>
        <div class={styles.sectionHead}>
          <div>
            <span class="label-tech">INTERRUTTORI DIRETTI · CLASSE SAFE</span>
            <h3 class={styles.sectionTitle}>Comandi rapidi (operator)</h3>
          </div>
        </div>

        <div class={styles.safeGrid}>
          {safeCommands.map((cmd) => {
            const disabled = !canOp || !schemaReady;
            return (
              <div key={cmd.key} class={styles.switchBox}>
                <div class={styles.switchTop}>
                  <div class={styles.switchHeader}>
                    <h4 class={styles.switchTitle}>{cmd.label.it}</h4>
                    <span class={`${styles.switchCode} mono`}>
                      C0 0x{cmd.action.toString(16).padStart(2, '0').toUpperCase()}
                    </span>
                  </div>

                  {cmd.key === 'allow_charge' && sample && (
                    <span
                      class={styles.liveChip}
                      style={{
                        borderColor: chargeBlocked ? 'var(--risk-danger)' : 'var(--energy-float)',
                        color: chargeBlocked ? 'var(--risk-danger)' : 'var(--energy-float)',
                      }}
                    >
                      {chargeBlocked ? 'STATO: CARICA BLOCCATA' : 'STATO: CARICA CONSENTITA'}
                    </span>
                  )}

                  {cmd.note && <p class={styles.switchNote}>{cmd.note}</p>}
                </div>

                <div>
                  <button
                    type="button"
                    class={styles.tactileBtn}
                    disabled={disabled}
                    onClick={() => runCommand(cmd)}
                  >
                    <span>Esegui {cmd.label.it.toLowerCase()}</span>
                    <span class="mono">→</span>
                  </button>
                  {!canOp && (
                    <div class={styles.roleNote} style={{ marginTop: '6px' }}>
                      Richiede ruolo operator (sei in sola lettura).
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Consolle protetta: Blocco carica a tempo + Uscita DC con sicura meccanica */}
      <section class={styles.sectionBlock}>
        <div class={styles.sectionHead}>
          <div>
            <span class="label-tech">CONSOLLE A SICURA · DANGER / CRITICAL</span>
            <h3 class={styles.sectionTitle}>Blocco carica e controllo uscita DC</h3>
          </div>
        </div>

        <div class={styles.guardedGrid}>
          {/* block_charge */}
          {blockCmd && (
            <div class={styles.dangerConsole}>
              <div class={styles.consoleHeader}>
                <div>
                  <div class={`${styles.switchCode} mono`}>
                    {blockCmd.key} · C0 0x{blockCmd.action.toString(16).padStart(2, '0').toUpperCase()}
                  </div>
                  <h4 class={styles.switchTitle}>{blockCmd.label.it}</h4>
                </div>
                <span
                  class={styles.riskTag}
                  style={{
                    color: riskColorVar(blockCmd.class),
                    borderColor: riskColorVar(blockCmd.class),
                  }}
                >
                  {riskLabel(blockCmd.class)}
                </span>
              </div>

              <div class={styles.timedNotice}>
                <strong>Solo a tempo:</strong> alla scadenza la carica riparte automaticamente (il
                server invia <code>allow_charge</code> · C0 01).
              </div>

              <div>
                <div class="label-tech" style={{ marginBottom: '6px' }}>
                  DURATA BLOCCO
                </div>
                <div class={styles.durationGrid}>
                  {BLOCK_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      class={`${styles.durBtn} ${preset === p.id ? styles.durBtnActive : ''}`}
                      disabled={!canAdm || !schemaReady}
                      onClick={() => setPreset(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    class={`${styles.durBtn} ${preset === 'custom' ? styles.durBtnActive : ''}`}
                    disabled={!canAdm || !schemaReady}
                    onClick={() => setPreset('custom')}
                  >
                    Altro
                  </button>
                </div>
              </div>

              {preset === 'custom' && (
                <div class={styles.customDurRow}>
                  <label class="label-tech" for="block-custom-min">
                    MINUTI (1–1440):
                  </label>
                  <input
                    id="block-custom-min"
                    type="number"
                    min={1}
                    max={1440}
                    class={`${styles.customDurInput} tnum`}
                    value={customMin}
                    disabled={!canAdm || !schemaReady}
                    onInput={(e) => setCustomMin((e.target as HTMLInputElement).value)}
                  />
                  <span class="tnum" style={{ fontSize: '0.8rem', color: 'var(--ink-secondary)' }}>
                    = {fmtDuration(selectedDurationS)}
                  </span>
                </div>
              )}

              {selectedDurationS > 1800 && (
                <p class={styles.switchNote}>
                  Nota: la durata predefinita massima sul server è 30 min (salvo diversa configurazione
                  del sito); oltre tale soglia il backend rifiuta il piano con codice{' '}
                  <code>duration</code>.
                </p>
              )}

              <button
                type="button"
                class={styles.dangerTrigger}
                disabled={!canAdm || !schemaReady}
                onClick={() => runCommand(blockCmd, selectedDurationS)}
              >
                <span class="tnum">Prepara blocco ({fmtDuration(selectedDurationS)})</span>
                <span class="mono">→</span>
              </button>

              {!canAdm && (
                <div class={styles.roleNote}>
                  Richiede ruolo <strong>admin</strong> + frase di conferma + accesso recente.
                </div>
              )}
            </div>
          )}

          {/* Uscita DC: load_off bloccato fisicamente + load_on solo admin */}
          <div class={styles.loadStack}>
            {loadOffCmd && (
              <div class={styles.permanentLockCard} aria-label="Spegnimento uscita DC bloccato">
                <div class={styles.hazardStripe} aria-hidden="true" />
                <div class={styles.consoleHeader}>
                  <div>
                    <div class={`${styles.switchCode} mono`}>
                      {loadOffCmd.key} · C0 0x{loadOffCmd.action.toString(16).padStart(2, '0').toUpperCase()}
                    </div>
                    <h4 class={styles.switchTitle}>{loadOffCmd.label.it}</h4>
                  </div>
                  <span
                    class={styles.riskTag}
                    style={{
                      color: 'var(--risk-critical)',
                      borderColor: 'var(--risk-critical)',
                    }}
                  >
                    Blocco permanente
                  </span>
                </div>

                {sample && (
                  <span
                    class={styles.liveChip}
                    style={{
                      borderColor: loadOn ? 'var(--energy-float)' : 'var(--risk-critical)',
                      color: loadOn ? 'var(--energy-float)' : 'var(--risk-critical)',
                    }}
                  >
                    {loadOn ? 'USCITA LOAD ATTUALMENTE ACCESA' : 'USCITA LOAD ATTUALMENTE SPENTA'}
                  </span>
                )}

                <p class={styles.switchNote}>
                  <strong>Interblocco fisico di sito (`link_power=load`):</strong> su questo impianto il
                  router 4G e il convertitore Elfin-EE11A sono alimentati dall'uscita LOAD. Spegnerla
                  taglierebbe il collegamento remoto rendendo impossibile il ripristino a distanza: il
                  backend rifiuta sempre il comando.
                </p>

                <div class={styles.lockPlate} role="status">
                  <span>SICURA MECCANICA INSERITA · COMANDO DISABILITATO</span>
                  <span aria-hidden="true">BLOCCATO</span>
                </div>
              </div>
            )}

            {loadOnCmd && (
              <div class={styles.criticalCard}>
                <div class={styles.consoleHeader}>
                  <div>
                    <div class={`${styles.switchCode} mono`}>
                      {loadOnCmd.key} · C0 0x{loadOnCmd.action.toString(16).padStart(2, '0').toUpperCase()}
                    </div>
                    <h4 class={styles.switchTitle}>{loadOnCmd.label.it}</h4>
                  </div>
                  <span
                    class={styles.riskTag}
                    style={{
                      color: riskColorVar(loadOnCmd.class),
                      borderColor: riskColorVar(loadOnCmd.class),
                    }}
                  >
                    {riskLabel(loadOnCmd.class)}
                  </span>
                </div>

                {loadOnCmd.note && <p class={styles.switchNote}>{loadOnCmd.note}</p>}

                <button
                  type="button"
                  class={styles.criticalTrigger}
                  disabled={!canAdm || !schemaReady}
                  onClick={() => runCommand(loadOnCmd)}
                >
                  <span>Prepara accensione uscita DC</span>
                  <span class="mono">→</span>
                </button>

                {!canAdm && (
                  <div class={styles.roleNote}>
                    Accessibile solo al ruolo <strong>admin</strong> (con frase, accesso recente e MFA).
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Eventuali nuovi comandi aggiunti in futuro dallo schema */}
      {extraCommands.length > 0 && (
        <section class={styles.sectionBlock}>
          <div class={styles.sectionHead}>
            <div>
              <span class="label-tech">ALTRI COMANDI NELLO SCHEMA</span>
              <h3 class={styles.sectionTitle}>Comandi aggiuntivi</h3>
            </div>
          </div>
          <div class={styles.safeGrid}>
            {extraCommands.map((cmd) => {
              const allowed = cmd.class === 'danger' || cmd.class === 'critical' ? canAdm : canOp;
              return (
                <div key={cmd.key} class={styles.switchBox}>
                  <div class={styles.switchTop}>
                    <h4 class={styles.switchTitle}>{cmd.label.it}</h4>
                    {cmd.note && <p class={styles.switchNote}>{cmd.note}</p>}
                  </div>
                  <button
                    type="button"
                    class={styles.tactileBtn}
                    disabled={!allowed || !schemaReady}
                    onClick={() => runCommand(cmd, cmd.timed_only ? 900 : undefined)}
                  >
                    <span>Prepara {cmd.label.it.toLowerCase()}</span>
                    <span class="mono">→</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Orologio DF (non disponibile, be-70) */}
      <section class={styles.sectionBlock}>
        <div class={styles.sectionHead}>
          <div>
            <span class="label-tech">OROLOGIO REGOLATORE · FRAME DF · BE-70</span>
            <h3 class={styles.sectionTitle}>Sincronizza orologio interno</h3>
          </div>
          <span
            class={styles.riskTag}
            style={{ color: 'var(--ink-muted)', borderColor: 'var(--line-strong)' }}
          >
            Non disponibile
          </span>
        </div>

        <div class={styles.clockPanel}>
          <div>
            <p class={styles.switchNote} style={{ color: 'var(--ink-primary)', marginBottom: '6px' }}>
              Il comando di sincronizzazione orologio (<code>DF</code>) non è disponibile sul regolatore
              AP60C attuale: il formato del frame viene rifiutato dal dispositivo (indagine in corso
              su <strong>be-70</strong>).
            </p>
            <p class={styles.switchNote}>
              L'app non si fida dell'orologio interno per il calcolo giornaliero (`today_wh`): l'energia
              del giorno (`derived.day_energy_wh`) e tutti i timestamp vengono calcolati dal server su
              ora locale Europe/Rome.
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div class={styles.clockDriftBox}>
              <span class="label-tech">DERIVA ATTUALE OROLOGIO</span>
              <span class={`${styles.driftVal} tnum`}>
                {driftS == null
                  ? '—'
                  : driftS === 0
                    ? '0 s (allineato)'
                    : `${driftS > 0 ? '+' : '−'}${Math.abs(driftS)} s (${fmtDuration(Math.abs(driftS))})`}
              </span>
            </div>

            <button type="button" class={styles.disabledBlockBtn} disabled>
              <span>Sincronizza orologio</span>
              <span class="mono">NON DISPONIBILE</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
