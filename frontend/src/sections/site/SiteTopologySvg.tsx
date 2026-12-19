import { useEffect, useRef, useState } from 'preact/hooks';
import { fmtA, fmtAge, fmtTemp, fmtV, fmtW, phaseLabel } from '@/core/format';
import type { SettingsValuesDecoded } from '@/core/api/types';
import { activeAlarms, isChargeBlocked, isLoadOn } from '@/core/state/bits';
import { appState, sampleAgeS } from '@/core/state/store';
import {
  readDecodedCv,
  TOPOLOGY_NODES,
  type SiteResolvedConfig,
  type TopologyNodeId,
} from './siteData';
import styles from './SiteSection.module.css';

interface SiteTopologySvgProps {
  loading: boolean;
  stale: boolean;
  offlineCache: boolean;
  config: SiteResolvedConfig;
  reduceMotion: boolean;
}

const NODE_ORDER: TopologyNodeId[] = ['pv', 'mppt', 'battery', 'load', 'elfin', 'router'];

function SvgStaleHeader({
  simCutoff,
  hasSample,
  stale,
}: {
  simCutoff: boolean;
  hasSample: boolean;
  stale: boolean;
}) {
  const age = stale ? sampleAgeS.value : null;
  const fill = simCutoff
    ? 'var(--risk-critical)'
    : !hasSample
      ? 'var(--ink-muted)'
      : stale
        ? 'var(--risk-caution)'
        : 'var(--energy-float)';

  const text = simCutoff
    ? 'SIMULAZIONE STACCO'
    : !hasSample
      ? 'NESSUN CAMPIONE'
      : stale
        ? `STALE · ${age !== null ? fmtAge(age).toUpperCase() : 'NO DATA'}`
        : 'TELEMETRIA LIVE';

  return (
    <text x="436" y="24" textAnchor="end" class={styles.svgMeta} fill={fill}>
      {text}
    </text>
  );
}

export function SiteTopologySvg({
  loading,
  stale,
  offlineCache,
  config,
  reduceMotion,
}: SiteTopologySvgProps) {
  const state = appState.value;
  const [selectedNode, setSelectedNode] = useState<TopologyNodeId>('load');
  const [simCutoff, setSimCutoff] = useState<boolean>(false);
  const [inViewport, setInViewport] = useState<boolean>(true);
  const [pageVisible, setPageVisible] = useState<boolean>(
    typeof document !== 'undefined' ? !document.hidden : true,
  );
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInViewport(entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const sample = state?.sample ?? null;
  const derived = state?.derived ?? null;
  const settingsVals = (state?.settings?.values ?? null) as SettingsValuesDecoded | null;
  const alarms = activeAlarms(sample);

  const rawLoadOn = sample ? isLoadOn(sample) : null;
  const loadKnown = simCutoff || sample !== null;
  const loadUnderLoadPower = config.linkPower === 'load' || config.linkPower === 'unknown';
  const loadPowered = simCutoff ? false : rawLoadOn === true;
  const loadWirePowered = simCutoff ? false : rawLoadOn !== false;
  const linkBlockedByLoad = !loadWirePowered && loadUnderLoadPower;

  const linkStatus = simCutoff
    ? 'offline'
    : state?.link.status ?? 'offline';
  const identityOk = state?.link.identity_ok ?? true;
  const chargeBlocked = isChargeBlocked(sample);

  const cutoffCv = readDecodedCv(settingsVals, 'cutoff_cv') ?? config.limits.cutoff_cv.min;
  const reconnectCv =
    readDecodedCv(settingsVals, 'reconnect_cv') ??
    cutoffCv + config.limits.reconnect_margin_cv;
  const cutoffV = cutoffCv / 100;
  const reconnectV = reconnectCv / 100;
  const battV = simCutoff ? Math.max(10.1, cutoffV - 0.15) : sample?.batt_v ?? null;
  const marginV = battV !== null ? battV - cutoffV : null;

  const pvV = sample?.pv_v ?? null;
  const chargeA = simCutoff ? 0 : sample?.charge_a ?? null;
  const powerW = simCutoff ? 0 : derived?.power_w ?? null;
  const phase = simCutoff ? 'blocked' : derived?.phase ?? null;

  const solarFlowing =
    !simCutoff &&
    !stale &&
    !offlineCache &&
    sample !== null &&
    (pvV ?? 0) > 13 &&
    (chargeA ?? 0) > 0.05;

  const battCharging = solarFlowing && (chargeA ?? 0) > 0.05;
  const linkOnline = !simCutoff && linkStatus === 'online' && !offlineCache;
  const animActive = !reduceMotion && inViewport && pageVisible && !stale && !simCutoff && !loading;

  const lowMargin = marginV !== null && marginV <= 0.6;
  const hasCutoffAlarm = simCutoff || alarms.some((a) => a.bit === 1);

  const pvStroke =
    stale || !sample
      ? 'var(--ink-muted)'
      : solarFlowing
        ? 'var(--energy-solar)'
        : 'var(--energy-night)';

  const battStroke = hasCutoffAlarm
    ? 'var(--risk-critical)'
    : lowMargin
      ? 'var(--risk-danger)'
      : stale || !sample
        ? 'var(--ink-muted)'
        : 'var(--energy-float)';

  const loadStroke = !loadKnown
    ? 'var(--ink-muted)'
    : !loadPowered
      ? 'var(--risk-critical)'
      : loadUnderLoadPower
        ? 'var(--energy-float)'
        : 'var(--energy-absorb)';

  const loadWireStroke = !loadKnown
    ? 'var(--ink-muted)'
    : loadPowered
      ? 'var(--energy-float)'
      : 'var(--risk-critical)';

  const elfinStroke = linkBlockedByLoad
    ? 'var(--risk-critical)'
    : linkOnline
      ? 'var(--energy-absorb)'
      : linkStatus === 'silent'
        ? 'var(--risk-caution)'
        : 'var(--risk-critical)';

  const routerStroke = linkBlockedByLoad
    ? 'var(--risk-critical)'
    : linkOnline
      ? 'var(--energy-float)'
      : linkStatus === 'silent'
        ? 'var(--risk-caution)'
        : 'var(--risk-critical)';

  const selectNode = (id: TopologyNodeId) => setSelectedNode(id);
  const onNodeKeyDown = (id: TopologyNodeId) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSelectedNode(id);
    }
  };

  const activeSpec = TOPOLOGY_NODES[selectedNode];

  const liveSummaryForNode = (id: TopologyNodeId): string => {
    if (loading && !sample) return 'Acquisizione telemetria…';
    switch (id) {
      case 'pv':
        return sample
          ? `${fmtV(pvV, 1)} · ${phaseLabel(phase)}${solarFlowing ? ' · flusso attivo' : ''}`
          : 'Nessun campione PV disponibile';
      case 'mppt':
        return sample
          ? `${fmtA(chargeA)} · ${fmtW(powerW)} · T.int ${fmtTemp(sample.temp_int_c)}`
          : 'In attesa di lettura B3/B2';
      case 'battery':
        return battV !== null
          ? `${fmtV(battV)} · Stacco ${fmtV(cutoffV)} · Riaggancio ${fmtV(reconnectV)}`
          : `Soglie configurate: stacco ${fmtV(cutoffV)} · riaggancio ${fmtV(reconnectV)}`;
      case 'load':
        return simCutoff
          ? 'SIMULAZIONE: Uscita LOAD aperta — scatola «12 Vdc» priva di tensione'
          : sample
            ? `Uscita ${rawLoadOn ? 'ACCESA' : 'SPENTA'} · Interblocco link_power=${config.linkPower}`
            : `Interblocco link_power=${config.linkPower} · may_touch_load=${String(config.mayTouchLoad)}`;
      case 'elfin':
        return linkBlockedByLoad
          ? 'SPENTO (manca +12V da LOAD) — RS485 muto verso server:2502'
          : `Link ${linkStatus.toUpperCase()} · Identità ${identityOk ? 'verificata' : 'DA CONFERMARE'}`;
      case 'router':
        return linkBlockedByLoad
          ? 'ISOLATO — Router 4G e Telecamere spenti fino a ricarica solare'
          : `Uplink ${linkStatus.toUpperCase()} · Polling ${config.pollIdleS}s riposo / ${config.pollLiveS}s live`;
    }
  };

  return (
    <section
      class={`${styles.topologyPanel} ${stale && !simCutoff ? styles.staleSurface : ''}`}
      aria-label="Schema topologico interattivo dell'impianto"
      ref={stageRef}
    >
      <div class={styles.topologyBar}>
        <div>
          <div class="label-tech">TAVOLA TOPOLOGICA · CABLAGGIO FISICO</div>
          <h2 class={styles.panelHeading}>
            {simCutoff
              ? 'Simulazione apertura uscita LOAD'
              : 'Flusso energetico & interblocco sito'}
          </h2>
        </div>

        <div class={styles.simToggle} role="group" aria-label="Modalità vista topologica">
          <button
            type="button"
            class={`${styles.simBtn} ${!simCutoff ? styles.simBtnActive : ''}`}
            aria-pressed={!simCutoff}
            onClick={() => setSimCutoff(false)}
          >
            Stato reale
          </button>
          <button
            type="button"
            class={`${styles.simBtn} ${simCutoff ? styles.simBtnDanger : ''}`}
            aria-pressed={simCutoff}
            onClick={() => setSimCutoff(true)}
          >
            Simula stacco LOAD
          </button>
        </div>
      </div>

      {simCutoff && (
        <div class={styles.simBanner} role="status">
          <span class="mono">ANTEPRIMA DIDATTICA</span>
          <span>
            Con <code>link_power={config.linkPower}</code> l’apertura del morsetto LOAD toglie +12 V alla scatola fusibili
            «12 Vdc»: <strong>Elfin-EE11A</strong>, <strong>Router 4G</strong> e <strong>Telecamere</strong> si spengono.
            Nessun comando remoto può riaccenderli finché il sole non riporta la batteria oltre{' '}
            <span class="tnum">{fmtV(reconnectV)}</span>.
          </span>
        </div>
      )}

      <div class={styles.svgFrame}>
        <div class={`${styles.svgCanvasWrap} ${animActive ? '' : styles.pausedMotion}`}>
          <svg
            class={styles.topologySvg}
            viewBox="0 0 460 470"
            role="img"
            aria-label="Diagramma interattivo del cablaggio tra Pannello PV, Regolatore MPPT AP60C, Batteria Gel 12V, Uscita LOAD, Elfin-EE11A, Router 4G e server mpptd"
          >
          <defs>
            <pattern id="site-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <path
                d="M 24 0 L 0 0 0 24"
                fill="none"
                stroke="rgba(255,255,255,0.035)"
                strokeWidth="0.7"
              />
            </pattern>
            <marker
              id="site-arrow-solar"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M1 1L9 5L1 9z" fill="var(--energy-solar)" />
            </marker>
            <marker
              id="site-arrow-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M1 1L9 5L1 9z" fill="var(--ink-muted)" />
            </marker>
          </defs>

          {/* Tela OLED e griglia di calibrazione */}
          <rect x="0" y="0" width="460" height="470" fill="var(--bg-void)" />
          <rect x="0" y="0" width="460" height="470" fill="url(#site-grid)" />

          {/* Croci di registro angolari */}
          <g stroke="rgba(255,255,255,0.22)" strokeWidth="1">
            <path d="M8 14h12M14 8v12" />
            <path d="M440 14h12M446 8v12" />
            <path d="M8 456h12M14 450v12" />
            <path d="M440 456h12M446 450v12" />
          </g>

          {/* Intestazione tecnica tavola */}
          <text x="24" y="24" class={styles.svgMeta}>
            CABLAGGIO REALE · 12V GEL
          </text>
          <SvgStaleHeader simCutoff={simCutoff} hasSample={sample !== null} stale={stale} />

          {/* ==================== CONNESSIONI FISICHE ==================== */}

          {/* 1. PV -> MPPT */}
          <line
            x1="150"
            y1="86"
            x2="196"
            y2="86"
            stroke={pvStroke}
            strokeWidth="2"
            strokeDasharray={solarFlowing ? undefined : '4 3'}
            markerEnd={solarFlowing ? 'url(#site-arrow-solar)' : 'url(#site-arrow-muted)'}
          />

          {/* 2. MPPT (B+/B-) <-> Batteria */}
          <path
            d="M 228 134 V 150 H 106 V 168"
            fill="none"
            stroke={battStroke}
            strokeWidth="2"
            strokeDasharray={sample ? undefined : '4 3'}
          />
          <text x="158" y="145" class={styles.svgWireLabel} textAnchor="middle">
            B+ / B− 12V
          </text>

          {/* 3. MPPT (LOAD +/-) -> Uscita LOAD */}
          <line
            x1="402"
            y1="134"
            x2="402"
            y2="168"
            stroke={loadStroke}
            strokeWidth="2.2"
          />
          <text x="410" y="155" class={styles.svgWireLabel}>
            LOAD +/−
          </text>

          {/* 4. RS485 Isolata: MPPT RJ45 -> canale x=216 -> Elfin A+/B- */}
          <path
            d="M 272 134 V 156 H 216 V 336 H 236"
            fill="none"
            stroke={linkBlockedByLoad ? 'var(--ink-muted)' : 'var(--energy-absorb)'}
            strokeWidth="1.6"
            strokeDasharray="5 3"
          />
          <text
            x="210"
            y="214"
            class={styles.svgWireLabel}
            textAnchor="middle"
            transform="rotate(-90 210 214)"
          >
            RS485 · ARANCIO A+/B−
          </text>

          {/* 5. Alimentazione +12V LOAD -> Router 4G (sinistra) + Elfin (destra) */}
          {/* Ramo verticale diretto verso Elfin +12V */}
          <path
            d="M 382 254 V 298"
            fill="none"
            stroke={loadWireStroke}
            strokeWidth="2"
            strokeDasharray={loadKnown && loadPowered ? undefined : '4 3'}
          />
          {/* Ramo verso Router 4G con ponte sopra RS485 x=216 */}
          <path
            d="M 284 254 V 274 H 222 A 6 6 0 0 0 210 274 H 106 V 298"
            fill="none"
            stroke={loadWireStroke}
            strokeWidth="2"
            strokeDasharray={loadKnown && loadPowered ? undefined : '4 3'}
          />
          <text x="330" y="288" class={styles.svgWireLabel} textAnchor="middle">
            +12V LOAD · FUS. 3A
          </text>

          {/* 6. Ethernet Elfin <-> Switch / Router 4G */}
          <line
            x1="236"
            y1="354"
            x2="202"
            y2="354"
            stroke={linkBlockedByLoad ? 'var(--ink-muted)' : 'var(--energy-absorb)'}
            strokeWidth="1.8"
            strokeDasharray={linkBlockedByLoad ? '3 3' : undefined}
          />
          <text x="219" y="348" class={styles.svgWireLabel} textAnchor="middle">
            ETH
          </text>

          {/* 7. Uplink 4G Router -> server:2502 */}
          <line
            x1="106"
            y1="378"
            x2="106"
            y2="408"
            stroke={routerStroke}
            strokeWidth="2"
            strokeDasharray={linkOnline ? undefined : '4 3'}
          />
          <text x="116" y="396" class={styles.svgWireLabel}>
            {linkBlockedByLoad
              ? 'UPLINK PERSO (NO +12V LOAD)'
              : linkOnline
                ? '4G/CGNAT → TCP :2502'
                : `COLLEGAMENTO ${linkStatus.toUpperCase()}`}
          </text>

          {/* ==================== NODI CLICCABILI ==================== */}

          {/* NODO 1: PANNELLO PV */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Pannello Fotovoltaico"
            aria-pressed={selectedNode === 'pv'}
            class={styles.svgNode}
            onClick={() => selectNode('pv')}
            onKeyDown={onNodeKeyDown('pv')}
          >
            <rect
              x="16"
              y="40"
              width="134"
              height="94"
              rx="4"
              fill={selectedNode === 'pv' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={selectedNode === 'pv' ? 'var(--ink-primary)' : pvStroke}
              strokeWidth={selectedNode === 'pv' ? '1.8' : '1.2'}
            />
            <text x="26" y="57" class={styles.svgNodeKicker}>
              INGRESSO PV
            </text>
            <text x="26" y="75" class={styles.svgNodeTitle}>
              Pannello Solare
            </text>
            <text x="26" y="104" class={styles.svgMetric} fill={pvStroke}>
              {pvV !== null ? fmtV(pvV, 1) : '— V'}
            </text>
            <text x="26" y="122" class={styles.svgNodeSub}>
              {solarFlowing ? 'GENERAZIONE ATTIVA' : phase === 'night' ? 'NOTTE / RIPOSO' : 'A RIPOSO'}
            </text>
          </g>

          {/* NODO 2: REGOLATORE MPPT AP60C */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Regolatore MPPT AP60C"
            aria-pressed={selectedNode === 'mppt'}
            class={styles.svgNode}
            onClick={() => selectNode('mppt')}
            onKeyDown={onNodeKeyDown('mppt')}
          >
            <rect
              x="196"
              y="40"
              width="248"
              height="94"
              rx="4"
              fill={selectedNode === 'mppt' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={
                selectedNode === 'mppt'
                  ? 'var(--ink-primary)'
                  : chargeBlocked
                    ? 'var(--risk-danger)'
                    : 'var(--line-strong)'
              }
              strokeWidth={selectedNode === 'mppt' ? '1.8' : '1.2'}
            />
            <text x="208" y="57" class={styles.svgNodeKicker}>
              REGOLATORE · ADDR 001 · 9600 8N1
            </text>
            <text x="208" y="75" class={styles.svgNodeTitle}>
              MPPT AP60C · 60 A
            </text>
            <text x="208" y="102" class={styles.svgMetric}>
              {chargeA !== null ? fmtA(chargeA) : '— A'}
            </text>
            <text x="308" y="102" class={styles.svgMetric} fill="var(--energy-solar)">
              {powerW !== null ? fmtW(powerW) : '— W'}
            </text>
            <text x="208" y="122" class={styles.svgNodeSub}>
              FASE: {phaseLabel(phase).toUpperCase()}
              {chargeBlocked ? ' · BLOCCATA' : ''}
            </text>
          </g>

          {/* NODO 3: BATTERIA GEL 12V */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Batteria Gel 12 V"
            aria-pressed={selectedNode === 'battery'}
            class={styles.svgNode}
            onClick={() => selectNode('battery')}
            onKeyDown={onNodeKeyDown('battery')}
          >
            <rect
              x="16"
              y="168"
              width="184"
              height="86"
              rx="4"
              fill={selectedNode === 'battery' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={selectedNode === 'battery' ? 'var(--ink-primary)' : battStroke}
              strokeWidth={selectedNode === 'battery' ? '1.8' : '1.3'}
            />
            <text x="26" y="185" class={styles.svgNodeKicker}>
              ACCUMULO PRIMARIO
            </text>
            <text x="26" y="203" class={styles.svgNodeTitle}>
              Batteria Gel 12 V
            </text>
            <text x="26" y="229" class={styles.svgMetric} fill={battStroke}>
              {battV !== null ? fmtV(battV) : '— V'}
            </text>
            <text x="26" y="245" class={styles.svgNodeSub}>
              STACCO {fmtV(cutoffV)} ·{' '}
              {marginV !== null
                ? marginV >= 0
                  ? `+${marginV.toFixed(2)}V`
                  : `${marginV.toFixed(2)}V`
                : '—'}
            </text>
          </g>

          {/* NODO 4: USCITA LOAD + INTERBLOCCO + SCATOLA FUSIBILI */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Uscita LOAD e interblocco"
            aria-pressed={selectedNode === 'load'}
            class={styles.svgNode}
            onClick={() => selectNode('load')}
            onKeyDown={onNodeKeyDown('load')}
          >
            <rect
              x="236"
              y="168"
              width="208"
              height="86"
              rx="4"
              fill={selectedNode === 'load' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={selectedNode === 'load' ? 'var(--ink-primary)' : loadStroke}
              strokeWidth={selectedNode === 'load' ? '1.8' : '1.4'}
            />
            <text x="248" y="185" class={styles.svgNodeKicker}>
              INTERBLOCCO: LINK_POWER = {config.linkPower.toUpperCase()}
            </text>
            <text x="248" y="203" class={styles.svgNodeTitle}>
              Uscita DC · LOAD
            </text>

            {/* Simbolo interruttore/contattore meccanico */}
            <g transform="translate(388, 196)">
              <circle cx="0" cy="12" r="2.8" fill={loadStroke} />
              <circle cx="34" cy="12" r="2.8" fill={loadStroke} />
              {!loadKnown ? (
                <line
                  x1="3"
                  y1="12"
                  x2="31"
                  y2="12"
                  stroke="var(--ink-muted)"
                  strokeWidth="2"
                  strokeDasharray="3 3"
                />
              ) : loadPowered ? (
                <line x1="3" y1="12" x2="31" y2="12" stroke={loadStroke} strokeWidth="2.4" />
              ) : (
                <line x1="3" y1="12" x2="27" y2="1" stroke="var(--risk-critical)" strokeWidth="2.4" />
              )}
            </g>

            <text x="248" y="227" class={styles.svgMetricSmall} fill={loadStroke}>
              {!loadKnown ? 'STATO LOAD: —' : loadPowered ? 'LOAD ACCESO' : 'LOAD APERTO'}
            </text>
            <text x="248" y="244" class={styles.svgNodeSub}>
              «12 Vdc» · {config.mayTouchLoad ? 'comando sbloccato' : 'blocco remoto'}
            </text>
          </g>

          {/* NODO 5: ROUTER 4G + SWITCH + TELECAMERE (sotto LOAD) */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Router 4G e Telecamere"
            aria-pressed={selectedNode === 'router'}
            class={styles.svgNode}
            onClick={() => selectNode('router')}
            onKeyDown={onNodeKeyDown('router')}
          >
            <rect
              x="16"
              y="298"
              width="186"
              height="80"
              rx="4"
              fill={selectedNode === 'router' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={selectedNode === 'router' ? 'var(--ink-primary)' : routerStroke}
              strokeWidth={selectedNode === 'router' ? '1.8' : '1.2'}
              opacity={linkBlockedByLoad ? 0.65 : 1}
            />
            <text x="26" y="315" class={styles.svgNodeKicker}>
              CARICO SITO · SOTTO LOAD
            </text>
            <text x="26" y="333" class={styles.svgNodeTitle}>
              Router 4G + Cam
            </text>
            <text x="26" y="354" class={styles.svgMetricSmall} fill={routerStroke}>
              {linkBlockedByLoad ? 'ALIMENTAZIONE ASSENTE' : linkOnline ? 'RETE ATTIVA' : linkStatus.toUpperCase()}
            </text>
            <text x="26" y="370" class={styles.svgNodeSub}>
              Switch TP-Link · SIM 4G
            </text>
          </g>

          {/* NODO 6: ELFIN-EE11A */}
          <g
            role="button"
            tabIndex={0}
            aria-label="Seleziona nodo Elfin-EE11A"
            aria-pressed={selectedNode === 'elfin'}
            class={styles.svgNode}
            onClick={() => selectNode('elfin')}
            onKeyDown={onNodeKeyDown('elfin')}
          >
            <rect
              x="236"
              y="298"
              width="208"
              height="80"
              rx="4"
              fill={selectedNode === 'elfin' ? 'var(--bg-elevated)' : 'var(--bg-panel)'}
              stroke={selectedNode === 'elfin' ? 'var(--ink-primary)' : elfinStroke}
              strokeWidth={selectedNode === 'elfin' ? '1.8' : '1.2'}
              opacity={linkBlockedByLoad ? 0.65 : 1}
            />
            <text x="248" y="315" class={styles.svgNodeKicker}>
              PONTE RS485 ↔ TCP · FUS. 3A
            </text>
            <text x="248" y="333" class={styles.svgNodeTitle}>
              Elfin-EE11A
            </text>
            <text x="248" y="354" class={styles.svgMetricSmall} fill={elfinStroke}>
              {linkBlockedByLoad
                ? 'SPENTO (NO +12V)'
                : linkOnline
                  ? 'REGISTRATO'
                  : linkStatus === 'silent'
                    ? 'REGOLATORE MUTO'
                    : 'DISCONNESSO'}
            </text>
            <text x="248" y="370" class={styles.svgNodeSub}>
              A+ B− · marrone N.C. · +12V LOAD
            </text>
          </g>

          {/* BARRA FINALE: SERVER MPPTD */}
          <g>
            <rect
              x="16"
              y="408"
              width="428"
              height="42"
              rx="4"
              fill="var(--bg-panel)"
              stroke={linkOnline ? 'var(--energy-float)' : 'var(--risk-critical)'}
              strokeWidth="1.2"
            />
            <circle
              cx="34"
              cy="429"
              r="4.5"
              fill={linkOnline ? 'var(--energy-float)' : 'var(--risk-critical)'}
            />
            <text x="48" y="425" class={styles.svgNodeTitle}>
              mpptd · server:2502
            </text>
            <text x="48" y="441" class={styles.svgNodeSub}>
              {linkBlockedByLoad
                ? 'SITO ISOLATO — Ripristino solo quando il sole ricarica la batteria'
                : `Stato link: ${linkStatus.toUpperCase()} · Identità: ${identityOk ? 'confermata' : 'da verificare'} · Fuso ${config.tz}`}
            </text>
          </g>
        </svg>

          {animActive && (
            <div class={styles.particleOverlay} aria-hidden="true">
              {solarFlowing && (
                <>
                  <span
                    class={`${styles.flowDot} ${styles.flowDotSolar} ${styles.particleX}`}
                    style={{ left: '33.91%', top: '18.30%' }}
                  />
                  <span
                    class={`${styles.flowDot} ${styles.flowDotSolar} ${styles.particleX} ${styles.particleDelay}`}
                    style={{ left: '33.91%', top: '18.30%' }}
                  />
                </>
              )}
              {battCharging && (
                <span
                  class={`${styles.flowDot} ${styles.flowDotFloat} ${styles.particlePulse}`}
                  style={{ left: '23.04%', top: '31.91%' }}
                />
              )}
              {loadKnown && loadPowered && (
                <>
                  <span
                    class={`${styles.flowDot} ${styles.flowDotFloat} ${styles.particlePulse}`}
                    style={{ left: '23.04%', top: '58.30%' }}
                  />
                  <span
                    class={`${styles.flowDot} ${styles.flowDotFloat} ${styles.particlePulse}`}
                    style={{ left: '83.04%', top: '58.72%' }}
                  />
                </>
              )}
              {linkOnline && (
                <span
                  class={`${styles.flowDot} ${styles.flowDotFloat} ${styles.particleY}`}
                  style={{ left: '23.04%', top: '82.98%' }}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Selettore rapido nodi per ergonomia touch mobile */}
      <div class={styles.nodeTabs} role="tablist" aria-label="Dettaglio nodo selezionato">
        {NODE_ORDER.map((id) => {
          const shortLabels: Record<TopologyNodeId, string> = {
            pv: 'PV SOLARE',
            mppt: 'MPPT AP60C',
            battery: 'BATTERIA 12V',
            load: 'USCITA LOAD',
            elfin: 'ELFIN-EE11A',
            router: 'ROUTER 4G',
          };
          const active = selectedNode === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              class={`${styles.nodeTab} ${active ? styles.nodeTabActive : ''}`}
              onClick={() => selectNode(id)}
            >
              {shortLabels[id]}
            </button>
          );
        })}
      </div>

      {/* Ispettore del nodo selezionato */}
      <div class={styles.inspector} aria-live="polite">
        <div class={styles.inspectorHead}>
          <div>
            <div class="label-tech">{activeSpec.code}</div>
            <h3 class={styles.inspectorTitle}>{activeSpec.title}</h3>
            <p class={styles.inspectorSub}>{activeSpec.subtitle}</p>
          </div>
          <div class={`${styles.inspectorLive} tnum`}>{liveSummaryForNode(selectedNode)}</div>
        </div>
        <div class={styles.inspectorGrid}>
          <div class={styles.inspectorCell}>
            <span class="label-tech">CABLAGGIO FISICO</span>
            <p>{activeSpec.wiringNote}</p>
          </div>
          <div class={styles.inspectorCell}>
            <span class="label-tech">GUARDIA &amp; SICUREZZA</span>
            <p>{activeSpec.guardNote}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
