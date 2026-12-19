import type { Schemas } from '../api/types';

export type MockScenario =
  | 'empty'
  | 'loading'
  | 'error'
  | 'stale'
  | 'offline'
  | 'alarm'
  | 'admin'
  | null;

const VALID_SCENARIOS = new Set<Exclude<MockScenario, null>>([
  'empty',
  'loading',
  'error',
  'stale',
  'offline',
  'alarm',
  'admin',
]);

/**
 * Legge eventuale scenario sintetico da `?__state=...` per collaudi e screenshot.
 * Quando non presente nell'URL restituisce null e non altera mai il runtime.
 */
export function getMockScenario(): MockScenario {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('__state');
  if (val && VALID_SCENARIOS.has(val as Exclude<MockScenario, null>)) {
    return val as Exclude<MockScenario, null>;
  }
  return null;
}

export function buildMockState(scenario: Exclude<MockScenario, null>): Schemas['State'] {
  const now = Math.floor(Date.now() / 1000);
  if (scenario === 'empty') {
    return {
      alerts: [],
      derived: null,
      last_error: null,
      link: { identity_ok: true, status: 'offline' },
      sample: null,
      settings: null,
      timed: [],
    };
  }
  if (scenario === 'stale' || scenario === 'offline') {
    return {
      alerts: [],
      derived: {
        clock_drift_s: 28990,
        day_energy_wh: 840,
        phase: 'night',
        power_w: 0,
      },
      last_error: 'Timeout lettura seriale Elfin-EE11A',
      link: { identity_ok: true, status: 'offline' },
      sample: {
        age_s: 4380,
        alarms: 0,
        batt_v: 12.14,
        charge_a: 0,
        charge_bits: 0,
        output_bits: 2,
        pv_v: 0.2,
        stale: true,
        temp_batt_c: 4.5,
        temp_int_c: 6.1,
        today_wh: 840,
        total_wh: 104143,
        ts: now - 4380,
      },
      settings: {
        age_s: 4380,
        values: {
          charge_cv: 1450,
          float_cv: 1380,
          cutoff_cv: 1050,
          reconnect_cv: 1200,
          max_charge_ca: 6000,
          output_mode: 1,
        },
      },
      timed: [],
    };
  }
  if (scenario === 'alarm') {
    return {
      alerts: [
        {
          id: 1,
          key: 'batt-low',
          title: 'Batteria vicina allo stacco',
          body: 'Tensione 11.42 V: rischio spegnimento uscita LOAD (router 4G ed Elfin).',
          priority: 'urgent',
          state: 'open',
          opened_at: now - 600,
          repeats: 0,
          suppressed: 0,
        },
      ],
      derived: {
        clock_drift_s: 12,
        day_energy_wh: 190,
        phase: 'blocked',
        power_w: 0,
      },
      last_error: null,
      link: { identity_ok: true, status: 'online' },
      sample: {
        age_s: 3,
        alarms: 0b00000010,
        batt_v: 11.42,
        charge_a: 0,
        charge_bits: 0b01000000,
        output_bits: 2,
        pv_v: 1.4,
        stale: false,
        temp_batt_c: 2.1,
        temp_int_c: 5.4,
        today_wh: 190,
        total_wh: 104143,
        ts: now - 3,
      },
      settings: {
        age_s: 30,
        values: {
          charge_cv: 1450,
          float_cv: 1380,
          cutoff_cv: 1050,
          reconnect_cv: 1200,
          max_charge_ca: 6000,
          output_mode: 1,
        },
      },
      timed: [],
    };
  }
  return {
    alerts: [],
    derived: {
      clock_drift_s: 0,
      day_energy_wh: 1620,
      phase: 'bulk',
      power_w: 248.4,
    },
    last_error: null,
    link: { identity_ok: true, status: 'online' },
    sample: {
      age_s: 2,
      alarms: 0,
      batt_v: 13.84,
      charge_a: 17.95,
      charge_bits: 0b00000101,
      output_bits: 0b00000011,
      pv_v: 41.2,
      stale: false,
      temp_batt_c: 14.2,
      temp_int_c: 21.6,
      today_wh: 1620,
      total_wh: 105763,
      ts: now - 2,
    },
    settings: {
      age_s: 45,
      values: {
        charge_cv: 1450,
        float_cv: 1380,
        cutoff_cv: 1050,
        reconnect_cv: 1200,
        max_charge_ca: 6000,
        output_mode: 1,
      },
    },
    timed: [],
  };
}
