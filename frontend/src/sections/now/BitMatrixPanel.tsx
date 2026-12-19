import { useState } from 'preact/hooks';
import type { Schemas } from '@/core/api/types';
import { decodeSampleBits, type DecodedBit } from '@/core/state/bits';
import styles from './now.module.css';

interface BitMatrixPanelProps {
  sample: Schemas['Sample'];
}

function fmtHex(n: number): string {
  return `0x${(n & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
}

function ledColor(bit: DecodedBit): string {
  if (!bit.active) return 'transparent';
  switch (bit.severity) {
    case 'critical':
      return 'var(--risk-critical)';
    case 'danger':
      return 'var(--risk-danger)';
    case 'caution':
      return 'var(--risk-caution)';
    case 'safe':
      return 'var(--energy-float)';
    default:
      return 'var(--energy-solar)';
  }
}

export function BitMatrixPanel({ sample }: BitMatrixPanelProps) {
  const [open, setOpen] = useState(false);

  const bits = decodeSampleBits(sample);
  const alarmBits = bits.filter((b) => b.byte === 'alarms');
  const chargeBits = bits.filter((b) => b.byte === 'charge');
  const outputBits = bits.filter((b) => b.byte === 'outputs');

  const activeTotal = bits.filter((b) => b.active).length;
  const activeAlarmCount = alarmBits.filter((b) => b.active).length;

  const groups: Array<{
    key: 'alarms' | 'charge' | 'outputs';
    title: string;
    hex: string;
    items: DecodedBit[];
  }> = [
    { key: 'alarms', title: 'ALLARMI', hex: fmtHex(sample.alarms), items: alarmBits },
    { key: 'charge', title: 'CARICA', hex: fmtHex(sample.charge_bits), items: chargeBits },
    { key: 'outputs', title: 'USCITE', hex: fmtHex(sample.output_bits), items: outputBits },
  ];

  return (
    <section class={styles.bitsPanel} aria-label="Registri di stato B3">
      <button
        type="button"
        class={styles.bitsToggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <div class={styles.bitsSummary}>
          <span class="label-tech">
            REGISTRI STATO B3 ·{' '}
            <span class="tnum">{activeTotal}</span> bit attivi ·{' '}
            <span
              class="tnum"
              style={{ color: activeAlarmCount > 0 ? 'var(--risk-critical)' : 'var(--ink-secondary)' }}
            >
              {activeAlarmCount} allarmi
            </span>
          </span>
          <span class={styles.bitsHex}>
            ALM {fmtHex(sample.alarms)} · CHG {fmtHex(sample.charge_bits)} · OUT{' '}
            {fmtHex(sample.output_bits)}
          </span>
        </div>
        <span class={`${styles.bitsChevron} ${open ? styles.bitsChevronOpen : ''}`} aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div class={styles.bitsBody}>
          {groups.map((g) => (
            <div key={g.key} class={styles.bitGroup}>
              <div class={styles.bitGroupHead}>
                <span class="label-tech">{g.title}</span>
                <span class="tnum" style={{ fontSize: '0.75rem', color: 'var(--ink-secondary)' }}>
                  {g.hex}
                </span>
              </div>
              <div class={styles.bitList}>
                {g.items.map((b) => (
                  <div
                    key={`${b.byte}-${b.bit}`}
                    class={`${styles.bitRow} ${b.active ? styles.bitRowActive : ''}`}
                  >
                    <span
                      class={styles.bitLed}
                      style={{
                        backgroundColor: ledColor(b),
                        borderColor: b.active ? ledColor(b) : 'var(--line-strong)',
                      }}
                    />
                    <span class={styles.bitIdx}>b{b.bit}</span>
                    <span>{b.label}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
