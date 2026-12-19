export type SeriesKey = 'batt_v' | 'pv_v' | 'charge_a' | 'temp_batt_c';

export interface SeriesConfig {
  key: SeriesKey;
  chLabel: string;
  label: string;
  unit: string;
  digits: number;
  color: string;
  cssVar: string;
  minSpan: number;
  nonNegative?: boolean;
}

export const HISTORY_SERIES: SeriesConfig[] = [
  {
    key: 'batt_v',
    chLabel: 'CH1',
    label: 'Batteria',
    unit: 'V',
    digits: 2,
    color: '#34D399',
    cssVar: 'var(--energy-float)',
    minSpan: 1.0,
    nonNegative: true,
  },
  {
    key: 'pv_v',
    chLabel: 'CH2',
    label: 'Pannello PV',
    unit: 'V',
    digits: 1,
    color: '#FFB800',
    cssVar: 'var(--energy-solar)',
    minSpan: 5.0,
    nonNegative: true,
  },
  {
    key: 'charge_a',
    chLabel: 'CH3',
    label: 'Corrente',
    unit: 'A',
    digits: 2,
    color: '#38BDF8',
    cssVar: 'var(--energy-absorb)',
    minSpan: 2.0,
    nonNegative: true,
  },
  {
    key: 'temp_batt_c',
    chLabel: 'CH4',
    label: 'Temp. batt.',
    unit: '°C',
    digits: 1,
    color: '#818CF8',
    cssVar: 'var(--energy-night)',
    minSpan: 4.0,
    nonNegative: false,
  },
];

export const SERIES_MAP: Record<SeriesKey, SeriesConfig> = {
  batt_v: HISTORY_SERIES[0],
  pv_v: HISTORY_SERIES[1],
  charge_a: HISTORY_SERIES[2],
  temp_batt_c: HISTORY_SERIES[3],
};

export const ALL_SERIES_QUERY = HISTORY_SERIES.map((s) => s.key).join(',');

export type WindowPreset = '1h' | '6h' | '24h' | '7g' | '30g' | 'custom' | 'day';
export type StepOption = 'auto' | 'raw' | '1m' | '1h' | '1d';

export const WINDOW_PRESETS: Array<{ id: Exclude<WindowPreset, 'custom' | 'day'>; label: string; seconds: number }> = [
  { id: '1h', label: '1h', seconds: 3600 },
  { id: '6h', label: '6h', seconds: 6 * 3600 },
  { id: '24h', label: '24h', seconds: 86400 },
  { id: '7g', label: '7g', seconds: 7 * 86400 },
  { id: '30g', label: '30g', seconds: 30 * 86400 },
];

export const STEP_OPTIONS: Array<{ id: StepOption; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'raw', label: 'Raw' },
  { id: '1m', label: '1m' },
  { id: '1h', label: '1h' },
  { id: '1d', label: '1g' },
];

export const PHASE_BAR_SEGMENTS = [
  { key: 'night', label: 'Notte', color: '#818CF8', opacity: 0.48 },
  { key: 'bulk', label: 'Bulk', color: '#FFB800', opacity: 0.95 },
  { key: 'absorb', label: 'Assorb.', color: '#38BDF8', opacity: 0.95 },
  { key: 'float', label: 'Float', color: '#34D399', opacity: 0.92 },
  { key: 'blocked', label: 'Bloccata', color: '#FB7185', opacity: 0.95 },
  { key: 'load_off', label: 'Stacco', color: '#EF4444', opacity: 1.0 },
] as const;
