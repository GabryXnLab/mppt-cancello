import { computed, signal } from '@preact/signals';
import {
  ApiError,
  applyPlan,
  planActions,
  planMacro,
  planProfile,
  planRaw,
  refreshSettings,
} from '../api/client';
import type { Schemas } from '../api/types';
import {
  authMode,
  hasAal2,
  hasRequiredRole,
  hestiaFactors,
  isRecentAuth,
  loginWithHestia,
  upgradeToAal2,
} from '../auth/store';
import { nowSec, refreshState, subscribeActionEvents, subscribeRuleEvents } from '../state/store';

export type PlanLifecycle =
  | 'idle'
  | 'planning'
  | 'reviewing'
  | 'applying'
  | 'background_macro'
  | 'result'
  | 'error';

export type PlanSource =
  | { kind: 'steps'; steps: Schemas['StepBody'][] }
  | { kind: 'profile'; id: string }
  | { kind: 'macro'; id: string }
  | { kind: 'raw'; hex: string };

export interface PlanContext {
  title?: string;
  subtitle?: string;
  /** Callback opzionale eseguita quando il piano termina con esito finale */
  onDone?: (applied: Schemas['Applied'] | null) => void;
}

export interface LiveMacroStep {
  step: number;
  key?: string | null;
  state: string;
  detail?: string | null;
  ts: number;
}

export const planLifecycle = signal<PlanLifecycle>('idle');
export const currentPlan = signal<Schemas['Plan'] | null>(null);
export const currentSource = signal<PlanSource | null>(null);
export const currentContext = signal<PlanContext>({});
export const planError = signal<{
  code?: string | null;
  title: string;
  detail: string;
  status?: number;
} | null>(null);
export const appliedResult = signal<Schemas['Applied'] | null>(null);
export const appliedMacroInfo = signal<Schemas['ApplyStarted'] | null>(null);
export const liveMacroSteps = signal<LiveMacroStep[]>([]);
export const macroFinalState = signal<string | null>(null);

// Stato input conferma locale
export const confirmChecked = signal<boolean>(false);
export const confirmPhraseInput = signal<string>('');

export const planRemainingSeconds = computed<number>(() => {
  const plan = currentPlan.value;
  if (!plan) return 0;
  return Math.max(0, plan.expires - nowSec.value);
});

export const isPlanExpired = computed<boolean>(() => {
  const plan = currentPlan.value;
  if (!plan) return false;
  return planRemainingSeconds.value <= 0;
});

/** Cambia a ogni piano aperto o chiuso: una risposta arrivata per un foglio che non c'è più si scarta. */
let sheet = 0;

let unsubActions: (() => void) | null = null;
let unsubRules: (() => void) | null = null;

function stopMacroSubscriptions(): void {
  unsubActions?.();
  unsubActions = null;
  unsubRules?.();
  unsubRules = null;
}

function startMacroSubscriptions(planId: string): void {
  stopMacroSubscriptions();
  unsubActions = subscribeActionEvents((ev) => {
    if (ev.plan_id !== planId) return;
    liveMacroSteps.value = [
      ...liveMacroSteps.value,
      {
        step: ev.step,
        key: ev.key,
        state: ev.state,
        detail: ev.detail,
        ts: ev.ts,
      },
    ];
  });
  unsubRules = subscribeRuleEvents((ev) => {
    if (ev.plan_id !== planId) return;
    macroFinalState.value = ev.state;
    if (ev.state === 'applied' || ev.state === 'failed' || ev.state === 'rejected' || ev.state === 'unverified') {
      stopMacroSubscriptions();
      void refreshState();
      currentContext.value.onDone?.(null);
    }
  });
}

function resetLocalInputs(): void {
  confirmChecked.value = false;
  confirmPhraseInput.value = '';
  planError.value = null;
  appliedResult.value = null;
  appliedMacroInfo.value = null;
  liveMacroSteps.value = [];
  macroFinalState.value = null;
}

async function createPlan(source: PlanSource, ctx: PlanContext = {}): Promise<void> {
  const mine = ++sheet;
  stopMacroSubscriptions();
  resetLocalInputs();
  currentSource.value = source;
  currentContext.value = ctx;
  currentPlan.value = null;
  planLifecycle.value = 'planning';

  try {
    let plan: Schemas['Plan'];
    if (source.kind === 'steps') {
      plan = await planActions(source.steps);
    } else if (source.kind === 'profile') {
      plan = await planProfile(source.id);
    } else if (source.kind === 'macro') {
      plan = await planMacro(source.id);
    } else {
      plan = await planRaw(source.hex);
    }
    if (mine !== sheet) return;
    currentPlan.value = plan;
    planLifecycle.value = 'reviewing';
  } catch (err) {
    if (mine !== sheet) return;
    if (err instanceof ApiError) {
      planError.value = {
        status: err.status,
        code: err.code,
        title: err.title,
        detail: err.detail,
      };
    } else {
      planError.value = {
        title: 'Errore nella pianificazione',
        detail: err instanceof Error ? err.message : 'Richiesta non riuscita',
      };
    }
    planLifecycle.value = 'error';
  }
}

export function openPlanFromSteps(steps: Schemas['StepBody'][], ctx?: PlanContext): Promise<void> {
  return createPlan({ kind: 'steps', steps }, ctx);
}

export function openPlanFromProfile(id: string, ctx?: PlanContext): Promise<void> {
  return createPlan({ kind: 'profile', id }, ctx);
}

export function openPlanFromMacro(id: string, ctx?: PlanContext): Promise<void> {
  return createPlan({ kind: 'macro', id }, ctx);
}

export function openPlanFromRaw(hex: string, ctx?: PlanContext): Promise<void> {
  return createPlan({ kind: 'raw', hex }, ctx);
}

export async function replanCurrent(): Promise<void> {
  const src = currentSource.value;
  if (!src) return;
  await createPlan(src, currentContext.value);
}

export async function refreshSettingsAndReplan(): Promise<void> {
  try {
    await refreshSettings();
    await refreshState();
  } catch {
    // Anche se fallisce, tenta o mostra l'errore nel prossimo passo
  }
  await replanCurrent();
}

export function closePlanSheet(): void {
  sheet++;
  stopMacroSubscriptions();
  planLifecycle.value = 'idle';
  currentPlan.value = null;
  currentSource.value = null;
  resetLocalInputs();
}

export function canSubmitPlan(plan: Schemas['Plan']): { ok: boolean; reason?: string } {
  if (isPlanExpired.value) {
    return { ok: false, reason: 'Il piano è scaduto (60 s). Ripianifica prima di applicare.' };
  }
  if (!hasRequiredRole(plan.requires.role)) {
    return { ok: false, reason: `Richiede ruolo ${plan.requires.role}.` };
  }
  if (plan.requires.recent && authMode.value === 'hestia' && !isRecentAuth.value) {
    return { ok: false, reason: 'Serve un accesso recente (≤ 5 min).' };
  }
  if (plan.requires.aal2 && authMode.value === 'hestia' && !hasAal2.value) {
    return { ok: false, reason: 'Serve verifica MFA (TOTP aal2).' };
  }
  if (plan.requires.confirm && !confirmChecked.value) {
    return { ok: false, reason: 'Attiva la conferma esplicita.' };
  }
  if (plan.requires.phrase) {
    const expected = (plan.phrase || '').trim();
    if (confirmPhraseInput.value.trim() !== expected) {
      return { ok: false, reason: 'Trascrivi esattamente la frase richiesta.' };
    }
  }
  return { ok: true };
}

export async function submitCurrentPlan(): Promise<void> {
  const plan = currentPlan.value;
  if (!plan) return;
  const gate = canSubmitPlan(plan);
  if (!gate.ok) {
    planError.value = { title: 'Conferma incompleta', detail: gate.reason || 'Controlla i requisiti' };
    return;
  }

  planLifecycle.value = 'applying';
  planError.value = null;
  const mine = sheet;
  const ctx = currentContext.value;

  try {
    const body: Schemas['ApplyBody'] = {
      confirm: true,
      phrase: plan.requires.phrase ? confirmPhraseInput.value.trim() : undefined,
    };
    const res = await applyPlan(plan.id, body);

    if (mine !== sheet) {
      // Il comando è partito comunque: si aggiorna lo stato e si avvisa chi l'aveva chiesto, non il foglio nuovo.
      void refreshState();
      if (!('macro_id' in res)) ctx.onDone?.(res as Schemas['Applied']);
      return;
    }

    if ('macro_id' in res && res.state === 'running') {
      appliedMacroInfo.value = res as Schemas['ApplyStarted'];
      planLifecycle.value = 'background_macro';
      startMacroSubscriptions(plan.id);
      return;
    }

    const applied = res as Schemas['Applied'];
    appliedResult.value = applied;
    planLifecycle.value = 'result';
    void refreshState();
    ctx.onDone?.(applied);
  } catch (err) {
    if (mine !== sheet) return;
    if (err instanceof ApiError) {
      planError.value = {
        status: err.status,
        code: err.code,
        title: err.title,
        detail: err.detail,
      };
      // Se 409/410/422/503 restiamo su reviewing o error così l'utente vede cosa fare
      planLifecycle.value = err.status === 428 ? 'reviewing' : 'error';
    } else {
      planError.value = {
        title: 'Applicazione non riuscita',
        detail: err instanceof Error ? err.message : 'Errore imprevisto',
      };
      planLifecycle.value = 'error';
    }
  }
}

export async function inlineReauthHestia(email: string, password: string): Promise<boolean> {
  return loginWithHestia(email, password);
}

export async function inlineVerifyTotp(code: string): Promise<boolean> {
  const verified = hestiaFactors.value.find((f) => f.status === 'verified') || hestiaFactors.value[0];
  if (!verified) return false;
  return upgradeToAal2(verified.id, code);
}
