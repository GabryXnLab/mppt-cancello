import type { components, Schemas } from '@api-schema';

export type { components, Schemas };

export type RiskClass = 'safe' | 'caution' | 'danger' | 'critical';
export type Role = 'viewer' | 'operator' | 'admin';
export type ParamKind = 'cv' | 'ca' | 'int' | 'enum' | 'flags' | 'hhmm';

export interface LocalizedText {
  en: string;
  it: string;
}

export interface DeviceParamOption {
  value: number;
  label: LocalizedText;
}

export interface DeviceParamSchema {
  key: string;
  code: number;
  kind: ParamKind;
  unit: string;
  min: number;
  max: number;
  step: number;
  effective_min: number;
  effective_max: number;
  current: number | null;
  relevant: boolean;
  relevant_if: unknown;
  class: RiskClass;
  label: LocalizedText;
  note: string;
  offset: number;
  width: number;
  values: DeviceParamOption[];
}

export interface DeviceCommandSchema {
  action: number;
  key: string;
  class: RiskClass;
  timed_only: boolean;
  label: LocalizedText;
  note: string;
}

export interface DeviceLimits {
  charge_cv?: { min: number; max: number };
  cutoff_cv?: { min: number; max: number };
  float_cv?: { min: number; max: number };
  overvoltage_margin_cv?: number;
  reconnect_margin_cv?: number;
}

export interface DeviceSchemaResponse {
  params: DeviceParamSchema[];
  commands: DeviceCommandSchema[];
  limits: DeviceLimits;
}

export interface HistorySeriesColumn {
  min: (number | null)[];
  avg: (number | null)[];
  max: (number | null)[];
}

export interface HistoryGap {
  from: number;
  to: number;
}

export interface HistoryResponse {
  from: number;
  to?: number;
  gap_s: number;
  gaps: HistoryGap[];
  series: Record<string, HistorySeriesColumn>;
  step?: string | null;
  t: number[];
}

export interface DayPhaseSecs {
  night: number;
  bulk: number;
  absorb: number;
  float: number;
  blocked: number;
  load_off: number;
}

export interface DaySummary {
  date: string;
  energy_wh: number;
  batt_min_v: number;
  batt_max_v: number;
  night_min_v: number | null;
  peak_charge_a: number;
  peak_pv_v: number;
  secs: DayPhaseSecs;
  first_charge_ts: number | null;
  first_float_ts: number | null;
  gaps: number;
  gap_secs: number;
}

export interface HistoryDaysResponse {
  from: string;
  to: string;
  days: DaySummary[];
}

export interface EnergyRow {
  period: string;
  energy_wh: number;
  days: number;
  gap_secs: number;
}

export interface EnergyResponse {
  by: 'day' | 'month' | 'year';
  items: EnergyRow[];
}

export interface SettingsValuesDecoded {
  address?: number;
  battery_count?: number;
  battery_type?: number;
  baud_code?: number;
  charge_cv?: number;
  cutoff_cv?: number;
  delay_off_s?: number;
  delay_on_s?: number;
  dusk_off_v?: number;
  dusk_on_v?: number;
  float_cv?: number;
  hw_max_ca?: number;
  max_charge_ca?: number;
  model_code?: number;
  nominal_cv?: number;
  output_mode?: number;
  overvoltage_cv?: number;
  overvoltage_recover_cv?: number;
  recognition?: number;
  reconnect_cv?: number;
  schedule_flags?: number;
  slots?: Array<{ hour: number; minute: number }>;
  working_ca?: number;
  [key: string]: unknown;
}

/** Tipi preparatori per voci in arrivo sul backend (be-77..be-83). */
export interface TimedAction {
  id: string;
  key: string;
  started_at: number;
  expires_at: number;
  remaining_s: number;
  restore_key?: string;
}

export interface NotifyChannelConfig {
  channel: string;
  enabled: boolean;
  min_priority: Schemas['Priority'];
}

export interface DeviceInfo {
  model?: string;
  serial?: string;
  firmware?: string;
  hardware?: string;
  updated_at?: number;
}

export interface SiteSettings {
  link_power: 'load' | 'battery' | string;
  may_touch_load: boolean;
  poll_idle_s: number;
  poll_live_s: number;
  sim_monthly_budget_mb?: number;
  limits?: Record<string, unknown>;
}
