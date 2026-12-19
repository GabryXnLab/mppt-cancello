import { computed, signal } from '@preact/signals';
import { registerSW } from 'virtual:pwa-register';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const PREF_AUTO_LIVE = 'mppt_pref_auto_live';
const PREF_REDUCE_MOTION = 'mppt_pref_reduce_motion';

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function writeBool(key: string, val: boolean): void {
  try {
    window.localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignora
  }
}

const deferredPrompt = signal<BeforeInstallPromptEvent | null>(null);
export const canInstallPwa = computed(() => deferredPrompt.value !== null);
export const swNeedRefresh = signal<boolean>(false);
export const swOfflineReady = signal<boolean>(false);
export const browserOffline = signal<boolean>(
  typeof navigator !== 'undefined' ? !navigator.onLine : false,
);
export const autoLiveOnOpen = signal<boolean>(readBool(PREF_AUTO_LIVE, false));
export const manualReduceMotion = signal<boolean>(readBool(PREF_REDUCE_MOTION, false));

const systemReducedMotion = signal<boolean>(
  typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
);

export const shouldReduceMotion = computed(
  () => manualReduceMotion.value || systemReducedMotion.value,
);

let updateSwFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let initialized = false;

export function initPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt.value = e as BeforeInstallPromptEvent;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt.value = null;
  });

  window.addEventListener('online', () => {
    browserOffline.value = false;
  });
  window.addEventListener('offline', () => {
    browserOffline.value = true;
  });

  const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  mq?.addEventListener?.('change', (e) => {
    systemReducedMotion.value = e.matches;
  });

  updateSwFn = registerSW({
    immediate: true,
    onNeedRefresh() {
      swNeedRefresh.value = true;
    },
    onOfflineReady() {
      swOfflineReady.value = true;
    },
  });
}

export async function promptInstallPwa(): Promise<boolean> {
  const prompt = deferredPrompt.value;
  if (!prompt) return false;
  await prompt.prompt();
  const choice = await prompt.userChoice;
  if (choice.outcome === 'accepted') {
    deferredPrompt.value = null;
    return true;
  }
  return false;
}

export async function applyPwaUpdate(): Promise<void> {
  if (updateSwFn) {
    await updateSwFn(true);
  }
}

export function setAutoLiveOnOpen(val: boolean): void {
  autoLiveOnOpen.value = val;
  writeBool(PREF_AUTO_LIVE, val);
}

export function setManualReduceMotion(val: boolean): void {
  manualReduceMotion.value = val;
  writeBool(PREF_REDUCE_MOTION, val);
}
