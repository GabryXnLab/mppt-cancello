import type { DeviceLimits, SettingsValuesDecoded, SiteSettings, Schemas } from '@/core/api/types';
import { getMockScenario } from '@/core/mock/scenarios';

export type TopologyNodeId = 'pv' | 'mppt' | 'battery' | 'load' | 'elfin' | 'router';

export type LinkPowerMode = 'load' | 'battery' | 'unknown';

export interface SiteApiCapabilities {
  siteSupported: boolean;
  sitePlanSupported: boolean;
  probed: boolean;
}

/**
 * Estensione compatibile con `SiteSettings` per accogliere i campi opzionali di be-81
 * (durate massime azioni a tempo e metadati sull'origine del valore).
 */
export interface SiteApiPayload extends SiteSettings {
  allow_load_control?: boolean;
  max_block_charge_s?: number;
  max_load_off_s?: number;
  tz?: string;
  sources?: Record<string, string>;
}

export interface SiteLimitsResolved {
  charge_cv: { min: number; max: number };
  float_cv: { min: number; max: number };
  cutoff_cv: { min: number; max: number };
  reconnect_margin_cv: number;
  overvoltage_margin_cv: number;
}

export interface SiteResolvedConfig {
  linkPower: LinkPowerMode;
  mayTouchLoad: boolean;
  pollIdleS: number;
  pollLiveS: number;
  liveTailS: number;
  settingsPollS: number;
  simMonthlyBudgetMb: number | null;
  maxBlockChargeS: number;
  maxLoadOffS: number;
  tz: string;
  limits: SiteLimitsResolved;
  sources: {
    site: 'api-site' | 'pre-be-81';
    limits: 'device-schema' | 'fallback';
    tz: 'meta' | 'fallback';
    fieldOrigins: Record<string, string>;
  };
}

export interface SiteEditDraft {
  link_power: LinkPowerMode;
  may_touch_load: boolean;
  poll_idle_s: number;
  poll_live_s: number;
  sim_monthly_budget_mb: string;
  charge_min_v: string;
  charge_max_v: string;
  float_min_v: string;
  float_max_v: string;
  cutoff_min_v: string;
  cutoff_max_v: string;
  reconnect_margin_v: string;
  overvoltage_margin_v: string;
  max_block_charge_min: number;
  max_load_off_min: number;
}

export interface TopologyNodeInfo {
  id: TopologyNodeId;
  code: string;
  title: string;
  subtitle: string;
  wiringNote: string;
  guardNote: string;
}

export const KNOWN_DEFAULT_LIMITS: SiteLimitsResolved = {
  charge_cv: { min: 1400, max: 1470 },
  float_cv: { min: 1350, max: 1390 },
  cutoff_cv: { min: 1050, max: 1180 },
  reconnect_margin_cv: 50,
  overvoltage_margin_cv: 50,
};

export const HARD_GUARD_CONSTANTS = {
  writesPerParamDay: 20,
  writesTotalDay: 100,
  ruleActionsDay: 3,
  loadSwitchGapS: 60,
  settingsMaxAgeS: 900,
  liveTailS: 60,
  settingsEveryS: 600,
  estimatedIdleMbMonth: 22,
  estimatedLiveMbDay: 7,
} as const;

export const TOPOLOGY_NODES: Record<TopologyNodeId, TopologyNodeInfo> = {
  pv: {
    id: 'pv',
    code: 'INGRESSO PV',
    title: 'Pannello Fotovoltaico',
    subtitle: 'Campo solare verso morsetti PV+/PV− del regolatore',
    wiringNote: 'Unica fonte di ricarica del sito: di notte o con cielo coperto scende sotto la soglia di carica.',
    guardNote: 'Senza sole dopo uno stacco per batteria scarica il sito resta isolato fino al riaggancio.',
  },
  mppt: {
    id: 'mppt',
    code: 'REGOLATORE MPPT',
    title: 'AMPINVT AP60C · 60 A',
    subtitle: 'Indirizzo bus 001 · Seriale 9600 8N1 (protocollo proprietario)',
    wiringNote: 'Porta RJ45 «RS485» isolata galvanicamente dalla batteria (+5 V interno non collegato).',
    guardNote: 'Scritture limitate a 20/parametro e 100 totali al giorno; B2 richiesto entro 15 min per agire.',
  },
  battery: {
    id: 'battery',
    code: 'ACCUMULO 12 V',
    title: 'Batteria Gel 12 V',
    subtitle: 'Alimentazione primaria regolatore e riserva notturna',
    wiringNote: 'Morsetti B+/B− sul regolatore; sensore temperatura dedicato per compensazione termica.',
    guardNote: 'Sotto la soglia di stacco (cutoff_cv) il regolatore apre LOAD e isola il collegamento.',
  },
  load: {
    id: 'load',
    code: 'USCITA DC · LOAD',
    title: 'Morsetto LOAD + Scatola Fusibili «12 Vdc»',
    subtitle: 'Interblocco attivo: link_power = load',
    wiringNote: 'Alimenta la scatola fusibili Kohree «12 Vdc» (fusibile 3 A dedicato sotto il ramo ROUTER).',
    guardNote: 'C0 04 (spegni carico), D0 0C (modalità uscita) e D0 23 (alza stacco) sono rifiutati sempre.',
  },
  elfin: {
    id: 'elfin',
    code: 'PONTE RS485 ↔ TCP',
    title: 'Elfin-EE11A (Eport-EE11C)',
    subtitle: 'TCP Client verso server:2502 · RegistMode Link',
    wiringNote: 'Morsettiera A+/−/B: bianco-arancio → A+, arancio → B−, marrone non collegato; +12V/− sotto LOAD.',
    guardNote: 'Riavvio/timeout TCP in ~17 s; se LOAD si apre per batteria scarica, Elfin perde alimentazione.',
  },
  router: {
    id: 'router',
    code: 'RETE SITO & TELECAMERE',
    title: 'Switch + Router 4G (TP-Link) + Telecamere',
    subtitle: 'Uplink 4G/CGNAT verso server mpptd',
    wiringNote: 'Elfin collegato via Ethernet allo switch delle telecamere e al router 4G, sotto uscita LOAD.',
    guardNote: 'Solo 30 s riposo / 3 s live gestiscono il traffico SIM; la perdita di LOAD taglia ogni accesso remoto.',
  },
};

let cachedSiteCapabilities: SiteApiCapabilities | null = null;
let siteCapabilitiesPromise: Promise<SiteApiCapabilities> | null = null;

function parseSiteCapabilities(rawText: string): SiteApiCapabilities {
  return {
    siteSupported: rawText.includes('"/api/v1/site"'),
    sitePlanSupported: rawText.includes('"/api/v1/site/plan"'),
    probed: true,
  };
}

/**
 * Controlla `/api/v1/openapi.json` una sola volta per sessione per evitare chiamate
 * automatiche 404 in console verso `/api/v1/site` finché be-81 non è esposta.
 */
export async function getSiteApiCapabilities(): Promise<SiteApiCapabilities> {
  const scenario = getMockScenario();
  if (scenario !== null && scenario !== 'admin') {
    return { siteSupported: false, sitePlanSupported: false, probed: false };
  }

  if (cachedSiteCapabilities) {
    return cachedSiteCapabilities;
  }
  if (siteCapabilitiesPromise) {
    return siteCapabilitiesPromise;
  }

  siteCapabilitiesPromise = (async () => {
    try {
      const res = await fetch('/api/v1/openapi.json', {
        headers: { Accept: 'application/json' },
        cache: 'no-cache',
      });
      if (!res.ok) {
        return { siteSupported: false, sitePlanSupported: false, probed: false };
      }
      const text = await res.text();
      const caps = parseSiteCapabilities(text);
      cachedSiteCapabilities = caps;
      return caps;
    } catch {
      return { siteSupported: false, sitePlanSupported: false, probed: false };
    } finally {
      siteCapabilitiesPromise = null;
    }
  })();

  return siteCapabilitiesPromise;
}

function readNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseRange(raw: unknown, fallback: { min: number; max: number }): { min: number; max: number } {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  const min = readNum(r.min);
  const max = readNum(r.max);
  if (min !== null && max !== null && min <= max) {
    return { min, max };
  }
  return fallback;
}

function normalizeLinkPower(raw: unknown): LinkPowerMode {
  if (raw === 'load' || raw === 'battery' || raw === 'unknown') return raw;
  return 'load';
}

export function resolveSiteConfig(
  siteApi: SiteApiPayload | null,
  schemaLimits: DeviceLimits | null | undefined,
  meta: Schemas['Meta'] | null | undefined,
): SiteResolvedConfig {
  const rawLimits = siteApi?.limits as Record<string, unknown> | undefined;

  const limits: SiteLimitsResolved = {
    charge_cv: schemaLimits?.charge_cv
      ? parseRange(schemaLimits.charge_cv, KNOWN_DEFAULT_LIMITS.charge_cv)
      : parseRange(rawLimits?.charge_cv, KNOWN_DEFAULT_LIMITS.charge_cv),
    float_cv: schemaLimits?.float_cv
      ? parseRange(schemaLimits.float_cv, KNOWN_DEFAULT_LIMITS.float_cv)
      : parseRange(rawLimits?.float_cv, KNOWN_DEFAULT_LIMITS.float_cv),
    cutoff_cv: schemaLimits?.cutoff_cv
      ? parseRange(schemaLimits.cutoff_cv, KNOWN_DEFAULT_LIMITS.cutoff_cv)
      : parseRange(rawLimits?.cutoff_cv, KNOWN_DEFAULT_LIMITS.cutoff_cv),
    reconnect_margin_cv:
      readNum(schemaLimits?.reconnect_margin_cv) ??
      readNum(rawLimits?.reconnect_margin_cv) ??
      KNOWN_DEFAULT_LIMITS.reconnect_margin_cv,
    overvoltage_margin_cv:
      readNum(schemaLimits?.overvoltage_margin_cv) ??
      readNum(rawLimits?.overvoltage_margin_cv) ??
      KNOWN_DEFAULT_LIMITS.overvoltage_margin_cv,
  };

  const hasSchemaLimits = Boolean(
    schemaLimits?.charge_cv || schemaLimits?.float_cv || schemaLimits?.cutoff_cv,
  );

  return {
    linkPower: siteApi ? normalizeLinkPower(siteApi.link_power) : 'load',
    mayTouchLoad: siteApi
      ? Boolean(siteApi.may_touch_load ?? siteApi.allow_load_control ?? false)
      : false,
    pollIdleS: siteApi?.poll_idle_s ?? 30,
    pollLiveS: siteApi?.poll_live_s ?? 3,
    liveTailS: HARD_GUARD_CONSTANTS.liveTailS,
    settingsPollS: HARD_GUARD_CONSTANTS.settingsEveryS,
    simMonthlyBudgetMb:
      typeof siteApi?.sim_monthly_budget_mb === 'number' &&
      Number.isFinite(siteApi.sim_monthly_budget_mb)
        ? siteApi.sim_monthly_budget_mb
        : null,
    maxBlockChargeS: siteApi?.max_block_charge_s ?? 1800,
    maxLoadOffS: siteApi?.max_load_off_s ?? 21600,
    tz: siteApi?.tz || meta?.tz || 'Europe/Rome',
    limits,
    sources: {
      site: siteApi ? 'api-site' : 'pre-be-81',
      limits: hasSchemaLimits ? 'device-schema' : 'fallback',
      tz: meta?.tz ? 'meta' : 'fallback',
      fieldOrigins: siteApi?.sources ?? {},
    },
  };
}

export function cvToVoltsStr(cv: number): string {
  return (cv / 100).toFixed(2);
}

export function voltsStrToCv(v: string): number | null {
  const num = Number(v.replace(',', '.').trim());
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

export function createDraftFromConfig(cfg: SiteResolvedConfig): SiteEditDraft {
  return {
    link_power: cfg.linkPower,
    may_touch_load: cfg.mayTouchLoad,
    poll_idle_s: cfg.pollIdleS,
    poll_live_s: cfg.pollLiveS,
    sim_monthly_budget_mb:
      cfg.simMonthlyBudgetMb !== null ? String(cfg.simMonthlyBudgetMb) : '',
    charge_min_v: cvToVoltsStr(cfg.limits.charge_cv.min),
    charge_max_v: cvToVoltsStr(cfg.limits.charge_cv.max),
    float_min_v: cvToVoltsStr(cfg.limits.float_cv.min),
    float_max_v: cvToVoltsStr(cfg.limits.float_cv.max),
    cutoff_min_v: cvToVoltsStr(cfg.limits.cutoff_cv.min),
    cutoff_max_v: cvToVoltsStr(cfg.limits.cutoff_cv.max),
    reconnect_margin_v: cvToVoltsStr(cfg.limits.reconnect_margin_cv),
    overvoltage_margin_v: cvToVoltsStr(cfg.limits.overvoltage_margin_cv),
    max_block_charge_min: Math.max(1, Math.round(cfg.maxBlockChargeS / 60)),
    max_load_off_min: Math.max(1, Math.round(cfg.maxLoadOffS / 60)),
  };
}

export interface SiteDraftValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  patch: Partial<SiteApiPayload>;
}

export function evaluateSiteDraft(
  base: SiteResolvedConfig,
  draft: SiteEditDraft,
): SiteDraftValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const patch: Partial<SiteApiPayload> = {};

  if (draft.link_power !== base.linkPower) {
    patch.link_power = draft.link_power;
  }
  if (draft.may_touch_load !== base.mayTouchLoad) {
    patch.may_touch_load = draft.may_touch_load;
    patch.allow_load_control = draft.may_touch_load;
  }

  if (draft.link_power === 'load' && draft.may_touch_load) {
    warnings.push(
      'Con link_power=load il server rifiuterà l’abilitazione di may_touch_load per proteggere router 4G ed Elfin.',
    );
  }
  if (draft.link_power === 'unknown') {
    warnings.push(
      'Con link_power=unknown l’interblocco tratta il sito come se fosse sotto uscita LOAD.',
    );
  }

  const idle = Math.round(draft.poll_idle_s);
  const live = Math.round(draft.poll_live_s);
  if (!Number.isFinite(idle) || idle < 5 || idle > 3600) {
    errors.push('Cadenza a riposo (poll_idle_s) deve essere compresa tra 5 s e 3600 s.');
  }
  if (!Number.isFinite(live) || live < 1 || live > 300) {
    errors.push('Cadenza live (poll_live_s) deve essere compresa tra 1 s e 300 s.');
  }
  if (Number.isFinite(idle) && Number.isFinite(live) && live > idle) {
    errors.push('La cadenza live non può essere più lenta della cadenza a riposo.');
  }
  if (idle !== base.pollIdleS) patch.poll_idle_s = idle;
  if (live !== base.pollLiveS) patch.poll_live_s = live;

  const budgetTrim = draft.sim_monthly_budget_mb.trim();
  const budgetVal = budgetTrim === '' ? null : Math.round(Number(budgetTrim));
  if (budgetTrim !== '' && (budgetVal === null || !Number.isFinite(budgetVal) || budgetVal < 5)) {
    errors.push('Il tetto mensile traffico SIM deve essere vuoto (disattivo) o almeno 5 MB.');
  } else if (budgetVal !== base.simMonthlyBudgetMb) {
    patch.sim_monthly_budget_mb = budgetVal ?? undefined;
  }

  const cMin = voltsStrToCv(draft.charge_min_v);
  const cMax = voltsStrToCv(draft.charge_max_v);
  const fMin = voltsStrToCv(draft.float_min_v);
  const fMax = voltsStrToCv(draft.float_max_v);
  const kMin = voltsStrToCv(draft.cutoff_min_v);
  const kMax = voltsStrToCv(draft.cutoff_max_v);
  const recM = voltsStrToCv(draft.reconnect_margin_v);
  const ovM = voltsStrToCv(draft.overvoltage_margin_v);

  if (cMin === null || cMax === null || cMin < 1200 || cMax > 1600 || cMin > cMax) {
    errors.push('Limiti tensione di carica non validi (intervallo consentito 12.00 – 16.00 V).');
  }
  if (fMin === null || fMax === null || fMin < 1200 || fMax > 1550 || fMin > fMax) {
    errors.push('Limiti tensione di mantenimento (float) non validi (12.00 – 15.50 V).');
  }
  if (kMin === null || kMax === null || kMin < 900 || kMax > 1300 || kMin > kMax) {
    errors.push('Limiti tensione di stacco (cutoff) non validi (9.00 – 13.00 V).');
  }
  if (recM === null || recM < 10 || recM > 300) {
    errors.push('Margine riaggancio non valido (0.10 – 3.00 V).');
  }
  if (ovM === null || ovM < 10 || ovM > 300) {
    errors.push('Margine sovratensione non valido (0.10 – 3.00 V).');
  }

  if (
    cMin !== null &&
    cMax !== null &&
    fMin !== null &&
    fMax !== null &&
    kMin !== null &&
    kMax !== null &&
    recM !== null &&
    ovM !== null
  ) {
    const limitsChanged =
      cMin !== base.limits.charge_cv.min ||
      cMax !== base.limits.charge_cv.max ||
      fMin !== base.limits.float_cv.min ||
      fMax !== base.limits.float_cv.max ||
      kMin !== base.limits.cutoff_cv.min ||
      kMax !== base.limits.cutoff_cv.max ||
      recM !== base.limits.reconnect_margin_cv ||
      ovM !== base.limits.overvoltage_margin_cv;

    if (limitsChanged) {
      patch.limits = {
        charge_cv: { min: cMin, max: cMax },
        float_cv: { min: fMin, max: fMax },
        cutoff_cv: { min: kMin, max: kMax },
        reconnect_margin_cv: recM,
        overvoltage_margin_cv: ovM,
      };
    }
  }

  const blockS = Math.round(draft.max_block_charge_min * 60);
  const loadOffS = Math.round(draft.max_load_off_min * 60);
  if (!Number.isFinite(blockS) || blockS < 60 || blockS > 86400) {
    errors.push('Durata massima blocco carica fuori intervallo (1 – 1440 min).');
  } else if (blockS !== base.maxBlockChargeS) {
    patch.max_block_charge_s = blockS;
  }
  if (!Number.isFinite(loadOffS) || loadOffS < 60 || loadOffS > 86400) {
    errors.push('Durata massima spegnimento carico fuori intervallo (1 – 1440 min).');
  } else if (loadOffS !== base.maxLoadOffS) {
    patch.max_load_off_s = loadOffS;
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    patch,
  };
}

export function readDecodedCv(
  values: SettingsValuesDecoded | null | undefined,
  key: keyof SettingsValuesDecoded,
): number | null {
  if (!values) return null;
  const raw = values[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

export function roleLabelIt(role: string | null | undefined): string {
  switch (role) {
    case 'admin':
      return 'Amministratore';
    case 'operator':
      return 'Operatore';
    case 'viewer':
      return 'Lettore';
    default:
      return 'Nessun ruolo';
  }
}

export function linkPowerLabelIt(mode: LinkPowerMode): string {
  switch (mode) {
    case 'load':
      return 'Uscita LOAD (load)';
    case 'battery':
      return 'Diretta su Batteria (battery)';
    case 'unknown':
      return 'Non confermata (unknown)';
  }
}
