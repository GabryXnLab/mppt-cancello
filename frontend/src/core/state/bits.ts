import type { RiskClass } from '../api/types';
import type { Schemas } from '@api-schema';

export interface DecodedBit {
  byte: 'alarms' | 'charge' | 'outputs';
  bit: number;
  label: string;
  active: boolean;
  severity: 'info' | RiskClass;
}

const ALARM_BITS: Array<{ bit: number; label: string; severity: RiskClass }> = [
  { bit: 0, label: 'Riconoscimento batteria anomalo', severity: 'danger' },
  { bit: 1, label: 'Batteria scarica (stacco uscita)', severity: 'critical' },
  { bit: 2, label: 'Ventola guasta', severity: 'danger' },
  { bit: 3, label: 'Sovratemperatura regolatore', severity: 'critical' },
  { bit: 4, label: 'Corto o sovracorrente uscita DC', severity: 'critical' },
  { bit: 5, label: 'Guasto sensore interno A', severity: 'caution' },
  { bit: 6, label: 'Guasto sensore interno B', severity: 'caution' },
  { bit: 7, label: 'Guasto sensore temperatura esterno', severity: 'caution' },
];

const CHARGE_BITS: Array<{ bit: number; label: string }> = [
  { bit: 0, label: 'In carica' },
  { bit: 1, label: 'Equalizzazione' },
  { bit: 2, label: 'Inseguimento MPPT' },
  { bit: 3, label: 'Mantenimento (Float)' },
  { bit: 4, label: 'Limite di corrente attivo' },
  { bit: 5, label: 'Riduzione per temperatura' },
  { bit: 6, label: 'Carica bloccata da remoto' },
  { bit: 7, label: 'Sovratensione pannello' },
];

const OUTPUT_BITS: Array<{ bit: number; label: string }> = [
  { bit: 0, label: 'Relè di carica attivo' },
  { bit: 1, label: 'Uscita DC (LOAD) accesa' },
  { bit: 2, label: 'Ventola attiva' },
  { bit: 4, label: 'Protezione sovraccarico uscita' },
  { bit: 5, label: 'Protezione sovratensione batteria' },
];

export function hasBit(value: number | undefined | null, bit: number): boolean {
  if (value == null) return false;
  return (value & (1 << bit)) !== 0;
}

export function decodeSampleBits(sample: Schemas['Sample'] | null | undefined): DecodedBit[] {
  if (!sample) return [];
  const out: DecodedBit[] = [];
  for (const b of ALARM_BITS) {
    out.push({
      byte: 'alarms',
      bit: b.bit,
      label: b.label,
      active: hasBit(sample.alarms, b.bit),
      severity: b.severity,
    });
  }
  for (const b of CHARGE_BITS) {
    out.push({
      byte: 'charge',
      bit: b.bit,
      label: b.label,
      active: hasBit(sample.charge_bits, b.bit),
      severity: b.bit === 6 ? 'danger' : b.bit === 7 ? 'caution' : 'info',
    });
  }
  for (const b of OUTPUT_BITS) {
    out.push({
      byte: 'outputs',
      bit: b.bit,
      label: b.label,
      active: hasBit(sample.output_bits, b.bit),
      severity: b.bit >= 4 ? 'danger' : b.bit === 1 ? 'safe' : 'info',
    });
  }
  return out;
}

export function activeAlarms(sample: Schemas['Sample'] | null | undefined): DecodedBit[] {
  return decodeSampleBits(sample).filter((b) => b.byte === 'alarms' && b.active);
}

export function isLoadOn(sample: Schemas['Sample'] | null | undefined): boolean {
  return hasBit(sample?.output_bits, 1);
}

export function isChargeBlocked(sample: Schemas['Sample'] | null | undefined): boolean {
  return hasBit(sample?.charge_bits, 6);
}
