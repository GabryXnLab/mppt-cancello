import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, pauseAutomation, resumeAutomation } from '@/core/api/client';
import { isOperator } from '@/core/auth/store';
import { fmtDateTime, fmtDuration } from '@/core/format';
import { appState, automationState, nowSec } from '@/core/state/store';
import { computePauseRemaining, PAUSE_PRESETS } from './ruleMeta';
import styles from './AutomationConsole.module.css';

interface AutomationConsoleProps {
  disabled?: boolean;
  onRefreshAutomation: () => Promise<void>;
}

function formatCountdownClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const hhmmss = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return d > 0 ? `${d}g ${hhmmss}` : hhmmss;
}

interface PauseTimerReadoutProps {
  pausedUntil: number;
  onExpired: () => void;
}

function PauseTimerReadout({ pausedUntil, onExpired }: PauseTimerReadoutProps) {
  const autoExpiredCheckedRef = useRef<number | null>(null);
  const { remainingS, isSimulatedClock } = computePauseRemaining({
    pausedUntil,
    nowLocalSec: nowSec.value,
    sampleTs: appState.value?.sample?.ts,
  });

  useEffect(() => {
    if (remainingS === 0 && autoExpiredCheckedRef.current !== pausedUntil) {
      autoExpiredCheckedRef.current = pausedUntil;
      onExpired();
    }
  }, [pausedUntil, remainingS, onExpired]);

  return (
    <div class={styles.timerReadout}>
      <div class={styles.timerBlock}>
        <span class="label-tech">RESIDUO {isSimulatedClock ? '· DEMO ×600' : ''}</span>
        <span class={`${styles.timerVal} tnum`}>
          {remainingS != null ? formatCountdownClock(remainingS) : '—'}
        </span>
      </div>
      <div class={styles.timerBlock}>
        <span class="label-tech">RIATTIVAZIONE</span>
        <span class={`${styles.timerSub} tnum`}>
          {fmtDateTime(pausedUntil)}
          {remainingS != null ? ` (${fmtDuration(remainingS)})` : ''}
        </span>
      </div>
    </div>
  );
}

export function AutomationConsole({ disabled = false, onRefreshAutomation }: AutomationConsoleProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canControl = isOperator.value && !disabled;
  const auto = automationState.value;
  const paused = Boolean(auto?.paused);
  const pausedUntil = auto?.paused_until ?? null;

  const handlePause = async (presetId: string, durationS: number) => {
    if (!canControl || busyId) return;
    setBusyId(presetId);
    setErrorMsg(null);
    try {
      const next = await pauseAutomation(durationS);
      automationState.value = next;
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.detail : 'Impossibile mettere in pausa le automazioni.');
    } finally {
      setBusyId(null);
    }
  };

  const handleResume = async () => {
    if (!canControl || busyId) return;
    setBusyId('resume');
    setErrorMsg(null);
    try {
      const next = await resumeAutomation();
      automationState.value = next;
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.detail : 'Impossibile riprendere le automazioni.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      class={`${styles.console} ${paused ? styles.consolePaused : ''}`}
      aria-label="Console pausa globale automazioni"
    >
      <div class={styles.consoleTop}>
        <div class={styles.statusBlock}>
          <div class="label-tech">CONSOLE PAUSA GLOBALE · GUARDIA DI SITO</div>
          <div class={styles.statusRow}>
            <span class={`${styles.led} ${paused ? styles.ledPaused : styles.ledActive}`} />
            <span class={styles.statusTitle}>
              {paused ? 'AUTOMAZIONI IN PAUSA' : 'AUTOMAZIONI ATTIVE'}
            </span>
          </div>
          <p class={styles.statusDesc}>
            {paused
              ? 'Comandi e scritture automatiche verso il regolatore sono sospesi; le notifiche e il monitoraggio restano attivi.'
              : 'Le regole abilitate valutano il regolatore ogni minuto ed eseguono azioni secondo i propri permessi.'}
          </p>
        </div>

        {paused && pausedUntil != null && (
          <PauseTimerReadout
            pausedUntil={pausedUntil}
            onExpired={() => void onRefreshAutomation()}
          />
        )}
      </div>

      <div class={styles.actionsRow}>
        <div class={styles.presetWrap}>
          <span class="label-tech">SOSPENDI PER</span>
          <div class={styles.presetGroup} role="group" aria-label="Durata pausa rapida">
            {PAUSE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                class={styles.presetBtn}
                disabled={!canControl || busyId !== null}
                onClick={() => void handlePause(p.id, p.duration_s)}
                title={
                  !isOperator.value
                    ? 'Richiede ruolo Operatore o Admin'
                    : p.id === 'indef'
                      ? 'Pausa massima consentita dal server: 7 giorni (604.800 s)'
                      : `Metti in pausa per ${p.label}`
                }
              >
                <span>{busyId === p.id ? 'Invio…' : p.label}</span>
                {p.sub && <span class={styles.presetSub}>{p.sub}</span>}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          class={`${styles.resumeBtn} ${paused ? '' : styles.resumeBtnIdle}`}
          disabled={!canControl || !paused || busyId !== null}
          onClick={() => void handleResume()}
        >
          {busyId === 'resume' ? 'Ripresa…' : 'Riprendi automazioni'}
        </button>
      </div>

      {errorMsg && <div class={styles.errorText}>{errorMsg}</div>}

      <div class={styles.footerNote}>
        <span>
          {isOperator.value
            ? '«Indefinita» applica il limite massimo di mpptd (7 giorni, revocabile in ogni momento).'
            : 'Ruolo viewer: stato visibile in sola lettura.'}
        </span>
      </div>
    </section>
  );
}
