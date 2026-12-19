import type { Schemas } from '@/core/api/types';

export const OFFLINE_CACHE_KEY = 'mppt_last_state_v1';

export interface OfflineCacheSnapshot {
  present: boolean;
  corrupted: boolean;
  bytes: number;
  savedAt: number | null;
  sampleTs: number | null;
  battV: number | null;
  phase: Schemas['Phase'] | null;
  linkStatus: string | null;
}

export function readOfflineCacheSnapshot(): OfflineCacheSnapshot {
  if (typeof window === 'undefined') {
    return {
      present: false,
      corrupted: false,
      bytes: 0,
      savedAt: null,
      sampleTs: null,
      battV: null,
      phase: null,
      linkStatus: null,
    };
  }

  try {
    const raw = window.localStorage.getItem(OFFLINE_CACHE_KEY);
    if (!raw) {
      return {
        present: false,
        corrupted: false,
        bytes: 0,
        savedAt: null,
        sampleTs: null,
        battV: null,
        phase: null,
        linkStatus: null,
      };
    }

    const bytes = new TextEncoder().encode(raw).length;
    try {
      const parsed = JSON.parse(raw) as {
        savedAt?: unknown;
        state?: Partial<Schemas['State']>;
      };
      if (!parsed || typeof parsed !== 'object' || !parsed.state) {
        return {
          present: true,
          corrupted: true,
          bytes,
          savedAt: null,
          sampleTs: null,
          battV: null,
          phase: null,
          linkStatus: null,
        };
      }

      const st = parsed.state;
      return {
        present: true,
        corrupted: false,
        bytes,
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : null,
        sampleTs: typeof st.sample?.ts === 'number' ? st.sample.ts : null,
        battV: typeof st.sample?.batt_v === 'number' ? st.sample.batt_v : null,
        phase: st.derived?.phase ?? null,
        linkStatus: st.link?.status ?? null,
      };
    } catch {
      return {
        present: true,
        corrupted: true,
        bytes,
        savedAt: null,
        sampleTs: null,
        battV: null,
        phase: null,
        linkStatus: null,
      };
    }
  } catch {
    return {
      present: false,
      corrupted: false,
      bytes: 0,
      savedAt: null,
      sampleTs: null,
      battV: null,
      phase: null,
      linkStatus: null,
    };
  }
}

export function clearOfflineCacheSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.removeItem(OFFLINE_CACHE_KEY);
    return true;
  } catch {
    return false;
  }
}
