import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Role } from '@/core/api/types';
import { openPlanFromRaw } from '@/core/plan/engine';
import {
  computeAmpinvtChecksum,
  formatByteHex,
  RAW_PRESETS,
  RAW_SLOT_LABELS,
  validateRawSlots,
} from './linkDiagData';
import styles from './LinkDiagSection.module.css';

interface RawConsoleProps {
  isAdmin: boolean;
  role: Role | null;
  linkStatus: string;
  externalLoad: { seq: number; bytes: string[] } | null;
  onPlanApplied?: () => void;
}

function roleLabelIt(role: Role | null): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'operator':
      return 'Operatore';
    case 'viewer':
      return 'Lettore';
    default:
      return 'Nessuno';
  }
}

function applyAutoChecksum(nextSlots: string[], autoChk: boolean): string[] {
  if (!autoChk) return nextSlots;
  const copy = [...nextSlots];
  const firstSeven = copy.slice(0, 7).map((s) => {
    const clean = s.trim();
    if (!clean) return 0;
    const n = parseInt(clean, 16);
    return Number.isNaN(n) ? 0 : n & 0xff;
  });
  copy[7] = formatByteHex(computeAmpinvtChecksum(firstSeven));
  return copy;
}

function formatSlotsAsLine(slots: string[]): string {
  return slots
    .map((s) => {
      const clean = s.trim().toUpperCase();
      return clean || '--';
    })
    .join(' ');
}

export function RawConsole({
  isAdmin,
  role,
  linkStatus,
  externalLoad,
  onPlanApplied,
}: RawConsoleProps) {
  const [slots, setSlots] = useState<string[]>(['01', 'B3', '01', '00', '00', '00', '00', 'B5']);
  const [autoChecksum, setAutoChecksum] = useState<boolean>(true);
  const [lineValue, setLineValue] = useState<string>('01 B3 01 00 00 00 00 B5');
  const [lineFocused, setLineFocused] = useState<boolean>(false);

  const slotRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lastSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!externalLoad || externalLoad.bytes.length !== 8) return;
    if (externalLoad.seq === lastSeqRef.current) return;
    lastSeqRef.current = externalLoad.seq;
    const upper = externalLoad.bytes.map((b) => b.toUpperCase().padStart(2, '0'));
    const next = applyAutoChecksum(upper, autoChecksum);
    setSlots(next);
    setLineValue(next.join(' '));
  }, [externalLoad, autoChecksum]);

  const validation = useMemo(() => validateRawSlots(slots), [slots]);

  const applyPreset = (hex: string) => {
    const clean = hex.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    const next: string[] = [];
    for (let i = 0; i < 8; i++) {
      next.push(clean.slice(i * 2, i * 2 + 2) || '00');
    }
    const finalSlots = applyAutoChecksum(next, autoChecksum);
    setSlots(finalSlots);
    setLineValue(finalSlots.join(' '));
  };

  const applyPastedHex = (rawText: string, startSlot = 0) => {
    const clean = rawText.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (!clean) return;
    const next = [...slots];
    let pos = startSlot;
    for (let i = 0; i < clean.length && pos < 8; i += 2) {
      if (pos === 7 && autoChecksum) break;
      next[pos] = clean.slice(i, i + 2);
      pos += 1;
    }
    const finalSlots = applyAutoChecksum(next, autoChecksum);
    setSlots(finalSlots);
    setLineValue(formatSlotsAsLine(finalSlots));
  };

  const handleSlotInput = (index: number, raw: string) => {
    if (index === 7 && autoChecksum) return;
    const clean = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (clean.length > 2) {
      applyPastedHex(clean, index);
      return;
    }

    const next = [...slots];
    next[index] = clean;
    const finalSlots = applyAutoChecksum(next, autoChecksum);
    setSlots(finalSlots);
    setLineValue(formatSlotsAsLine(finalSlots));

    if (clean.length === 2) {
      const nextTarget = index + 1;
      if (nextTarget < (autoChecksum ? 7 : 8)) {
        slotRefs.current[nextTarget]?.focus();
        slotRefs.current[nextTarget]?.select();
      }
    }
  };

  const handleSlotBlur = (index: number) => {
    if (index === 7 && autoChecksum) return;
    const current = slots[index] ?? '';
    if (current.length === 1) {
      const next = [...slots];
      next[index] = `0${current}`;
      const finalSlots = applyAutoChecksum(next, autoChecksum);
      setSlots(finalSlots);
      setLineValue(formatSlotsAsLine(finalSlots));
    }
  };

  const handleSlotKeyDown = (index: number, e: KeyboardEvent) => {
    if (e.key === 'Backspace' && !slots[index] && index > 0) {
      e.preventDefault();
      slotRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      const target = e.target as HTMLInputElement;
      if (target.selectionStart === 0 && target.selectionEnd === 0) {
        e.preventDefault();
        slotRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowRight' && index < (autoChecksum ? 6 : 7)) {
      const target = e.target as HTMLInputElement;
      if (target.selectionStart === target.value.length) {
        e.preventDefault();
        slotRefs.current[index + 1]?.focus();
      }
    }
  };

  const handleLineInput = (raw: string) => {
    setLineValue(raw.toUpperCase());
    const clean = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    const next = [...slots];
    for (let i = 0; i < 8; i++) {
      if (i === 7 && autoChecksum) continue;
      const chunk = clean.slice(i * 2, i * 2 + 2);
      next[i] = chunk;
    }
    const finalSlots = applyAutoChecksum(next, autoChecksum);
    setSlots(finalSlots);
  };

  const handleLineBlur = () => {
    setLineFocused(false);
    const padded = slots.map((s) => (s.length === 1 ? `0${s}` : s));
    const finalSlots = applyAutoChecksum(padded, autoChecksum);
    setSlots(finalSlots);
    setLineValue(formatSlotsAsLine(finalSlots));
  };

  const handleToggleAutoChecksum = () => {
    const nextAuto = !autoChecksum;
    setAutoChecksum(nextAuto);
    if (nextAuto) {
      const finalSlots = applyAutoChecksum(slots, true);
      setSlots(finalSlots);
      setLineValue(formatSlotsAsLine(finalSlots));
    }
  };

  const handleFixChecksum = () => {
    if (validation.computedChecksum === null) return;
    const next = [...slots];
    next[7] = formatByteHex(validation.computedChecksum);
    setSlots(next);
    setLineValue(next.join(' '));
  };

  const handleOpenPlan = () => {
    if (!validation.complete) return;
    void openPlanFromRaw(validation.spacedHex, {
      title: 'Console RAW · Invio frame RS485',
      subtitle: `${validation.summary} · ${validation.spacedHex}`,
      onDone: () => {
        onPlanApplied?.();
      },
    });
  };

  if (!isAdmin) {
    return (
      <section class={styles.consolePanel} aria-label="Console di frame RAW">
        <header class={styles.consoleHeader}>
          <div>
            <span class="label-tech">CONSOLE DI FRAME RAW · 8 BYTE AMPINVT</span>
            <h2 class={styles.panelTitle}>Accesso riservato Admin</h2>
          </div>
          <span class={`${styles.roleLockBadge} mono`}>
            Ruolo: {roleLabelIt(role)}
          </span>
        </header>

        <div class={styles.lockBox}>
          <p class={styles.lockText}>
            L’invio diretto di frame esadecimali sul bus RS485 bypassa le verifiche di registro ed è
            consentito solo al ruolo <strong>Admin</strong> (con conferma critica, frase e verifica MFA).
          </p>
          <p class={styles.lockSub}>
            Per leggere lo stato o eseguire comandi e modifiche guidate usa la sezione <strong>Controllo</strong>.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section class={`${styles.consolePanel} ${styles.consolePanelAdmin}`} aria-label="Console di frame RAW">
      <header class={styles.consoleHeader}>
        <div>
          <div class={styles.kickerLine}>
            <span class="label-tech">CONSOLE DI FRAME RAW · 8 BYTE AMPINVT</span>
            <span class={`${styles.criticalPill} mono`}>CLASSE CRITICO</span>
          </div>
          <h2 class={styles.panelTitle}>Composizione frame esadecimale</h2>
        </div>

        <button
          type="button"
          class={`${styles.toggleBtn} ${autoChecksum ? styles.toggleBtnActive : ''}`}
          onClick={handleToggleAutoChecksum}
          aria-pressed={autoChecksum}
        >
          <span class={`${styles.autoDot} ${autoChecksum ? styles.autoDotOn : ''}`} />
          <span class="mono">Checksum auto (B7)</span>
        </button>
      </header>

      {/* Preset rapidi sola lettura */}
      <div class={styles.presetRow}>
        <span class="label-tech">PRESET SOLA LETTURA</span>
        <div class={styles.presetButtons}>
          {RAW_PRESETS.map((preset) => {
            const active = validation.spacedHex === preset.hex;
            return (
              <button
                key={preset.id}
                type="button"
                class={`${styles.presetBtn} ${active ? styles.presetBtnActive : ''}`}
                onClick={() => applyPreset(preset.hex)}
              >
                <span class={styles.presetTitle}>{preset.label}</span>
                <span class={`${styles.presetHex} mono`}>{preset.hex}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 8 slot byte interattivi */}
      <div class={styles.slotBank} role="group" aria-label="Slot esadecimali B0..B7">
        {RAW_SLOT_LABELS.map((meta) => {
          const idx = meta.index;
          const isChk = idx === 7;
          const isLocked = isChk && autoChecksum;
          const val = slots[idx] ?? '';
          const invalidByte = val.length !== 2 || !/^[0-9A-F]{2}$/.test(val);
          const badAddr = idx === 0 && !invalidByte && val !== '01';
          const badChk = isChk && validation.complete && !validation.checksumMatch;

          return (
            <div
              key={meta.slot}
              class={`${styles.byteSlot} ${isChk ? styles.byteSlotChk : ''} ${
                invalidByte || badAddr || badChk ? styles.byteSlotError : ''
              }`}
            >
              <div class={styles.slotTopMeta}>
                <span class={`${styles.slotIndex} mono`}>{meta.slot}</span>
                <span class={`${styles.slotRole} mono`}>{meta.role}</span>
              </div>
              <input
                ref={(el) => {
                  slotRefs.current[idx] = el;
                }}
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                spellcheck={false}
                aria-label={`${meta.slot} (${meta.role})`}
                class={`${styles.slotInput} tnum`}
                value={val}
                readOnly={isLocked}
                tabIndex={isLocked ? -1 : 0}
                onInput={(e) => handleSlotInput(idx, (e.target as HTMLInputElement).value)}
                onBlur={() => handleSlotBlur(idx)}
                onKeyDown={(e) => handleSlotKeyDown(idx, e)}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text') || '';
                  if (pasted.replace(/[^0-9a-fA-F]/g, '').length > 2) {
                    e.preventDefault();
                    applyPastedHex(pasted, idx);
                  }
                }}
              />
              <span class={`${styles.slotFoot} mono`}>
                {isLocked ? 'AUTO' : isChk ? 'SUM&FF' : `0x${val || '--'}`}
              </span>
            </div>
          );
        })}
      </div>

      {/* Campo esadecimale continuo sincronizzato */}
      <div class={styles.lineWrap}>
        <label class={styles.lineLabel} for="raw-hex-line">
          <span class="label-tech">STRINGA HEX CONTINUA (SINCRONIZZATA)</span>
          <span class={`${styles.lineMeta} mono`}>
            {validation.computedChecksum !== null
              ? `CHK ATTESO: 0x${formatByteHex(validation.computedChecksum)}`
              : '8 BYTE RICHIESTI'}
          </span>
        </label>
        <input
          id="raw-hex-line"
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          spellcheck={false}
          class={`${styles.lineInput} mono tnum`}
          value={lineFocused ? lineValue : formatSlotsAsLine(slots)}
          onFocus={() => {
            setLineFocused(true);
            setLineValue(formatSlotsAsLine(slots));
          }}
          onInput={(e) => handleLineInput((e.target as HTMLInputElement).value)}
          onBlur={handleLineBlur}
          placeholder="01 B3 01 00 00 00 00 B5"
        />
      </div>

      {/* Stato validazione e correzione checksum */}
      <div class={styles.validationArea}>
        {validation.errors.length > 0 ? (
          <div class={styles.valErrorBox}>
            {validation.errors.map((err, i) => (
              <div key={i} class={styles.valLine}>
                <span>▲ {err}</span>
              </div>
            ))}
            {!autoChecksum && validation.complete && !validation.checksumMatch && validation.computedChecksum !== null && (
              <button type="button" class={styles.miniBtn} onClick={handleFixChecksum}>
                Imposta B7 = 0x{formatByteHex(validation.computedChecksum)}
              </button>
            )}
          </div>
        ) : (
          <div class={styles.valOkBox}>
            <span class="mono">✓ {validation.summary}</span>
          </div>
        )}

        {validation.warnings.map((w, i) => (
          <div key={i} class={styles.valWarnBox}>
            <span>▲ {w}</span>
          </div>
        ))}

        {linkStatus !== 'online' && (
          <div class={styles.valWarnBox}>
            <span>
              ▲ Collegamento attualmente «{linkStatus}»: il server rifiuterà l’applicazione finché il
              regolatore non torna online.
            </span>
          </div>
        )}
      </div>

      {/* Nota sui comandi vietati rifiutati dal server */}
      <div class={styles.forbiddenNote}>
        <div class="label-tech">GUARDIE DEL CODEC SUL SERVER (POST /raw)</div>
        <p class={styles.forbiddenCopy}>
          Il backend rifiuta prima di toccare il bus: frame ≠ 8 byte, indirizzo B0 ≠ <code class="mono">01</code>,
          checksum errato, <code class="mono">DE</code> (baud seriale), <code class="mono">EE</code> (solo risposta),
          scritture <code class="mono">D0/DB</code> su <code class="mono">0A</code> (tensione nominale) e{' '}
          <code class="mono">11</code> (modello), e i comandi a tempo <code class="mono">C0 02</code> /{' '}
          <code class="mono">C0 04</code> (usare la sezione Controllo).
        </p>
      </div>

      {/* Invio a PlanSheet */}
      <div class={styles.consoleFooter}>
        <div class={`${styles.previewHex} mono tnum`}>
          {validation.spacedHex}
        </div>
        <button
          type="button"
          class={styles.btnCritical}
          disabled={!validation.complete}
          onClick={handleOpenPlan}
        >
          Prepara piano RAW (Critico)
        </button>
      </div>
    </section>
  );
}
