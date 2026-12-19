import { signal } from '@preact/signals';
import { lazy, type ComponentType } from 'preact/compat';
import type { Role } from './api/types';

export interface RouteMeta {
  path: string;
  label: string;
  shortLabel: string;
  group: 'principale' | 'automazioni' | 'sistema';
  minRole: Role;
  description: string;
  component: ComponentType;
}

const NowSection = lazy(() => import('@/sections/now'));
const HistorySection = lazy(() => import('@/sections/history'));
const ControlSection = lazy(() => import('@/sections/control'));
const RulesSection = lazy(() => import('@/sections/rules'));
const FlowsSection = lazy(() => import('@/sections/flows'));
const ProfilesSection = lazy(() => import('@/sections/profiles'));
const AlertsSection = lazy(() => import('@/sections/alerts'));
const ActionsLogSection = lazy(() => import('@/sections/actions-log'));
const LinkDiagSection = lazy(() => import('@/sections/link-diag'));
const AccessSection = lazy(() => import('@/sections/access'));
const SiteSection = lazy(() => import('@/sections/site'));
const AuthSection = lazy(() => import('@/sections/auth'));

export const ROUTES: RouteMeta[] = [
  {
    path: '/adesso',
    label: 'Adesso',
    shortLabel: 'Adesso',
    group: 'principale',
    minRole: 'viewer',
    description: 'Flusso solare dal vivo, batteria e margine di stacco',
    component: NowSection,
  },
  {
    path: '/storico',
    label: 'Storico ed energia',
    shortLabel: 'Storico',
    group: 'principale',
    minRole: 'viewer',
    description: 'Tracce storiche, energia giornaliera e salute batteria',
    component: HistorySection,
  },
  {
    path: '/controllo',
    label: 'Controllo regolatore',
    shortLabel: 'Controllo',
    group: 'principale',
    minRole: 'viewer',
    description: 'Soglie, impostazioni, comandi sicuri e cronologia B2',
    component: ControlSection,
  },
  {
    path: '/avvisi',
    label: 'Avvisi e notifiche',
    shortLabel: 'Avvisi',
    group: 'principale',
    minRole: 'viewer',
    description: 'Allarmi aperti, cronologia avvisi e canali',
    component: AlertsSection,
  },
  {
    path: '/automazioni/regole',
    label: 'Regole automatiche',
    shortLabel: 'Regole',
    group: 'automazioni',
    minRole: 'viewer',
    description: 'Soglie, bit, fasi, dry-run e replay sullo storico',
    component: RulesSection,
  },
  {
    path: '/automazioni/flussi',
    label: 'Macro e script Rhai',
    shortLabel: 'Flussi',
    group: 'automazioni',
    minRole: 'viewer',
    description: 'Sequenze multi-passo e script sandbox in Rhai',
    component: FlowsSection,
  },
  {
    path: '/profili',
    label: 'Profili',
    shortLabel: 'Profili',
    group: 'automazioni',
    minRole: 'viewer',
    description: 'Set di impostazioni salvati e confronto delta',
    component: ProfilesSection,
  },
  {
    path: '/registro',
    label: 'Registro azioni',
    shortLabel: 'Registro',
    group: 'sistema',
    minRole: 'viewer',
    description: 'Audit immutabile dei comandi e frame TX/RX',
    component: ActionsLogSection,
  },
  {
    path: '/diagnostica',
    label: 'Collegamento e frame',
    shortLabel: 'Diagnostica',
    group: 'sistema',
    minRole: 'viewer',
    description: 'Traffico SIM, integrità RS485 e console RAW',
    component: LinkDiagSection,
  },
  {
    path: '/accessi',
    label: 'Accessi e token',
    shortLabel: 'Accessi',
    group: 'sistema',
    minRole: 'admin',
    description: 'Ruoli utenti Hestia e token macchina',
    component: AccessSection,
  },
  {
    path: '/sito',
    label: 'Impostazioni sito',
    shortLabel: 'Sito',
    group: 'sistema',
    minRole: 'admin',
    description: 'Topologia alimentazione LOAD, cadenze e limiti',
    component: SiteSection,
  },
  {
    path: '/accesso',
    label: 'Identità e PWA',
    shortLabel: 'App',
    group: 'sistema',
    minRole: 'viewer',
    description: 'Sessione, verifica TOTP, installazione e preferenze',
    component: AuthSection,
  },
];

function normalizePath(pathname: string): string {
  if (!pathname || pathname === '/') return '/adesso';
  const clean = pathname.replace(/\/+$/, '') || '/adesso';
  return clean;
}

export const currentPath = signal<string>(
  typeof window !== 'undefined' ? normalizePath(window.location.pathname) : '/adesso',
);

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    currentPath.value = normalizePath(window.location.pathname);
  });
}

export function navigate(path: string): void {
  const next = normalizePath(path);
  const search = window.location.search;
  if (next !== currentPath.value) {
    window.history.pushState(null, '', `${next}${search}`);
    currentPath.value = next;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

export function matchRoute(path: string): RouteMeta {
  return ROUTES.find((r) => r.path === path) || ROUTES[0];
}
