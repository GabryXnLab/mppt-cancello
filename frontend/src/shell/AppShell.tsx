import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { currentRole, authMe } from '../core/auth/store';
import { fmtAge } from '../core/format';
import { PlanSheet } from '../core/plan/PlanSheet';
import { applyPwaUpdate, browserOffline, swNeedRefresh } from '../core/pwa/store';
import { ROUTES, currentPath, navigate, type RouteMeta } from '../core/router';
import {
  appState,
  cachedAtTs,
  fromOfflineCache,
  isAutomationPaused,
  isStale,
  liveEnabled,
  openAlertsCount,
  sampleAgeS,
  setLiveMode,
  streamLabel,
} from '../core/state/store';
import styles from './AppShell.module.css';

interface AppShellProps {
  children: ComponentChildren;
}

const DOCK_PATHS = ['/adesso', '/storico', '/controllo', '/avvisi'];

function DockIcon({ path }: { path: string }) {
  switch (path) {
    case '/adesso':
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1" />
        </svg>
      );
    case '/storico':
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M3 17l5-6 4 3 6-8 3 2" />
          <path d="M3 21h18" strokeOpacity="0.45" />
        </svg>
      );
    case '/controllo':
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="2" fill="var(--bg-void)" />
          <circle cx="15" cy="12" r="2" fill="var(--bg-void)" />
          <circle cx="11" cy="17" r="2" fill="var(--bg-void)" />
        </svg>
      );
    case '/avvisi':
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M6 15V10a6 6 0 1112 0v5l2 2H4l2-2z" />
          <path d="M10 20a2 2 0 004 0" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
          <path d="M4 6h7v7H4zM13 6h7v7h-7zM4 15h7v5H4zM13 15h7v5h-7z" />
        </svg>
      );
  }
}

export function AppShell({ children }: AppShellProps) {
  const [hubOpen, setHubOpen] = useState(false);

  const path = currentPath.value;
  const st = appState.value;
  const linkStatus = st?.link.status ?? 'offline';
  const stale = isStale.value;
  const age = sampleAgeS.value;
  const live = liveEnabled.value;
  const alertsCount = openAlertsCount.value;
  const paused = isAutomationPaused.value;
  const offline = fromOfflineCache.value || browserOffline.value;

  const linkColor =
    offline || linkStatus === 'offline'
      ? 'var(--risk-critical)'
      : stale || linkStatus === 'silent'
        ? 'var(--risk-caution)'
        : 'var(--energy-float)';

  const linkText = offline
    ? 'OFFLINE'
    : linkStatus === 'online'
      ? 'ONLINE'
      : linkStatus === 'silent'
        ? 'MUTO'
        : 'GIÙ';

  const handleNav = (target: string) => {
    setHubOpen(false);
    navigate(target);
  };

  const groups: Array<{ id: RouteMeta['group']; label: string }> = [
    { id: 'principale', label: 'TELEMETRIA & CONTROLLO' },
    { id: 'automazioni', label: 'AUTOMAZIONI & PROFILI' },
    { id: 'sistema', label: 'SISTEMA & SICUREZZA' },
  ];

  return (
    <div class={styles.layout}>
      {/* Rail laterale su desktop */}
      <aside class={styles.rail} aria-label="Navigazione sezioni">
        <div class={styles.railBrand}>
          <span class={styles.brandTitle}>CANCELLO SOLARE</span>
          <span class="label-tech">MPPT AP60C · 12V</span>
        </div>

        <nav class={styles.railNav}>
          {groups.map((g) => (
            <div key={g.id} class={styles.railGroup}>
              <div class="label-tech">{g.label}</div>
              {ROUTES.filter((r) => r.group === g.id).map((r) => {
                const active = path === r.path;
                return (
                  <button
                    key={r.path}
                    type="button"
                    class={`${styles.railLink} ${active ? styles.railLinkActive : ''}`}
                    onClick={() => handleNav(r.path)}
                  >
                    <span>{r.label}</span>
                    {r.path === '/avvisi' && alertsCount > 0 && (
                      <span class={`${styles.badge} tnum`}>{alertsCount}</span>
                    )}
                    {r.minRole === 'admin' && <span class={styles.roleMark}>A</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div class={styles.railFooter}>
          <div class="label-tech">
            {authMe.value?.name || authMe.value?.sub || 'Sessione'} · {currentRole.value || '—'}
          </div>
          <div class="label-tech">FLUSSO: {streamLabel.value.toUpperCase()}</div>
        </div>
      </aside>

      {/* Colonna principale */}
      <div class={styles.mainCol}>
        <header class={styles.topbar}>
          <div class={styles.statusCluster}>
            <span class={styles.statusDot} style={{ backgroundColor: linkColor }} />
            <span class={`${styles.statusWord} mono`}>{linkText}</span>
            <span class={styles.sep}>·</span>
            <span class={`${styles.ageText} tnum ${stale ? styles.ageStale : ''}`}>
              {age !== null ? fmtAge(age) : 'nessun dato'}
            </span>
            {paused && (
              <button
                type="button"
                class={styles.pausePill}
                onClick={() => handleNav('/automazioni/regole')}
              >
                AUTO IN PAUSA
              </button>
            )}
          </div>

          <button
            type="button"
            class={`${styles.liveBtn} ${live ? styles.liveBtnOn : ''} mono`}
            onClick={() => setLiveMode(!live)}
            title="Live porta la lettura a 3 s invece di 30 s (consuma traffico SIM)"
            aria-pressed={live}
          >
            <span class={styles.liveDot} />
            <span>{live ? 'LIVE 3s' : 'RIPOSO 30s'}</span>
          </button>
        </header>

        {swNeedRefresh.value && (
          <div class={styles.noticeBar}>
            <span>È disponibile una nuova versione della PWA.</span>
            <button type="button" class={styles.noticeBtn} onClick={() => void applyPwaUpdate()}>
              Aggiorna
            </button>
          </div>
        )}

        {fromOfflineCache.value && (
          <div class={`${styles.noticeBar} ${styles.noticeWarn}`}>
            <span>
              Modalità offline: ultima lettura salvata
              {cachedAtTs.value ? ` (${fmtAge(Math.floor(Date.now() / 1000) - cachedAtTs.value)})` : ''}.
            </span>
          </div>
        )}

        <main class={styles.content}>{children}</main>
      </div>

      {/* Dock mobile inferiore */}
      <nav class={styles.dock} aria-label="Navigazione rapida">
        {DOCK_PATHS.map((p) => {
          const meta = ROUTES.find((r) => r.path === p)!;
          const active = path === p && !hubOpen;
          return (
            <button
              key={p}
              type="button"
              class={`${styles.dockItem} ${active ? styles.dockItemActive : ''}`}
              onClick={() => handleNav(p)}
            >
              <span class={styles.dockIconWrap}>
                <DockIcon path={p} />
                {p === '/avvisi' && alertsCount > 0 && (
                  <span class={`${styles.dockBadge} tnum`}>{alertsCount}</span>
                )}
              </span>
              <span class={styles.dockLabel}>{meta.shortLabel}</span>
            </button>
          );
        })}

        <button
          type="button"
          class={`${styles.dockItem} ${hubOpen ? styles.dockItemActive : ''}`}
          onClick={() => setHubOpen(!hubOpen)}
          aria-expanded={hubOpen}
        >
          <span class={styles.dockIconWrap}>
            <DockIcon path="menu" />
          </span>
          <span class={styles.dockLabel}>Menu</span>
        </button>
      </nav>

      {/* Hub full-screen mobile per tutte le 12 sezioni */}
      {hubOpen && (
        <div class={styles.hubOverlay} role="dialog" aria-modal="true" aria-label="Tutte le sezioni">
          <div class={styles.hubHeader}>
            <div>
              <div class="label-tech">CANCELLO SOLARE · INDICE COMPLETO</div>
              <div class={styles.hubSub}>
                Ruolo: <strong>{currentRole.value || 'nessuno'}</strong> · Flusso:{' '}
                <span class="mono">{streamLabel.value}</span>
              </div>
            </div>
            <button
              type="button"
              class={styles.hubClose}
              onClick={() => setHubOpen(false)}
              aria-label="Chiudi menu"
            >
              ✕
            </button>
          </div>

          <div class={styles.hubGroups}>
            {groups.map((g) => (
              <section key={g.id} class={styles.hubSection}>
                <div class="label-tech">{g.label}</div>
                <div class={styles.hubGrid}>
                  {ROUTES.filter((r) => r.group === g.id).map((r) => {
                    const active = path === r.path;
                    return (
                      <button
                        key={r.path}
                        type="button"
                        class={`${styles.hubCell} ${active ? styles.hubCellActive : ''}`}
                        onClick={() => handleNav(r.path)}
                      >
                        <div class={styles.hubCellTop}>
                          <span class={styles.hubCellTitle}>{r.label}</span>
                          {r.minRole === 'admin' && <span class={styles.roleMark}>ADMIN</span>}
                        </div>
                        <span class={styles.hubCellDesc}>{r.description}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}

      <PlanSheet />
    </div>
  );
}
