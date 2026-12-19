import type { DeviceInfo, Schemas } from '@/core/api/types';
import { fmtAge, fmtBytes, fmtDateTime, fmtDuration } from '@/core/format';
import { nowSec, sampleAgeS } from '@/core/state/store';
import {
  linkStatusMeta,
  type LinkDiagCapabilities,
  type NormalizedLinkData,
} from './linkDiagData';
import styles from './LinkDiagSection.module.css';

function LiveSampleAgeText({ prefix }: { prefix: string }) {
  return <>{prefix}{fmtAge(sampleAgeS.value)}</>;
}

function LiveServiceUptime({ startedAt }: { startedAt?: number | null }) {
  const uptimeS =
    typeof startedAt === 'number' && startedAt > 0
      ? Math.max(0, nowSec.value - startedAt)
      : null;
  return <>{uptimeS !== null ? fmtDuration(uptimeS) : '—'}</>;
}

function LiveRelativeAge({ ts }: { ts?: number | null }) {
  if (!ts) return null;
  return <> · {fmtAge(Math.max(0, nowSec.value - ts))}</>;
}

interface LinkSimMonitorProps {
  data: NormalizedLinkData;
  meta: Schemas['Meta'] | null;
  capabilities: LinkDiagCapabilities;
  deviceInfo: DeviceInfo | null;
  deviceInfoLoading: boolean;
  deviceInfoError: string | null;
  deviceInfoRefreshing: boolean;
  confirmingIdentity: boolean;
  identityError: string | null;
  identityFeedback: string | null;
  isAdmin: boolean;
  isOperator: boolean;
  reduceMotion: boolean;
  stale: boolean;
  lastError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onConfirmIdentity: () => void;
  onRefreshDeviceInfo: () => void;
}

export function LinkSimMonitor({
  data,
  meta,
  capabilities,
  deviceInfo,
  deviceInfoLoading,
  deviceInfoError,
  deviceInfoRefreshing,
  confirmingIdentity,
  identityError,
  identityFeedback,
  isAdmin,
  isOperator,
  reduceMotion,
  stale,
  lastError,
  refreshing,
  onRefresh,
  onConfirmIdentity,
  onRefreshDeviceInfo,
}: LinkSimMonitorProps) {
  const statusInfo = linkStatusMeta(data.status);

  const hasIntruders = data.intruders > 0;
  const hasRejected = data.rejected > 0;
  const identityAlert = !data.identityOk;

  const framesTotal = data.framesTotal;
  const pct = (n: number) => (framesTotal > 0 ? (n / framesTotal) * 100 : 0);

  return (
    <section
      class={`${styles.monitorPanel} ${stale ? styles.panelStale : ''}`}
      style={{ '--link-tone': statusInfo.tone } as Record<string, string>}
      aria-label="Monitor collegamento e budget SIM"
    >
      {/* Testata strumentazione RF / Elfin */}
      <header class={styles.monitorHeader}>
        <div class={styles.carrierCluster}>
          <div class={styles.rfBeaconWrap} aria-hidden="true">
            <span
              class={`${styles.rfBeaconRing} ${
                data.status === 'online' && !reduceMotion ? styles.rfBeaconPulse : ''
              }`}
            />
            <span class={styles.rfBeaconCore} />
          </div>
          <div class={styles.carrierText}>
            <div class={styles.kickerLine}>
              <span class="label-tech">COLLEGAMENTO RF · ELFIN-EE11A</span>
              <span class={`${styles.codeTag} mono`} style={{ color: statusInfo.tone, borderColor: statusInfo.tone }}>
                {statusInfo.code}
              </span>
              {stale && (
                <span class={`${styles.stalePill} mono`}>
                  <LiveSampleAgeText prefix="NON AGGIORNATO · " />
                </span>
              )}
            </div>
            <h1 class={styles.sectionTitle}>{statusInfo.label}</h1>
            <p class={styles.carrierDesc}>{statusInfo.desc}</p>
          </div>
        </div>

        <div class={styles.monitorActions}>
          <button
            type="button"
            class={styles.actionBtn}
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? 'Aggiorno…' : 'Aggiorna'}
          </button>
        </div>
      </header>

      {(stale || lastError) && (
        <div class={`${styles.noticeStrip} ${lastError ? styles.noticeDanger : styles.noticeWarn}`}>
          <span class="mono">
            {lastError ? `ERRORE BUS: ${lastError}` : <LiveSampleAgeText prefix="TELEMETRIA DATATA: " />}
          </span>
        </div>
      )}

      <div class={styles.monitorGrid}>
        {/* Colonna sinistra: Identità, sicurezza TCP, servizio e hardware */}
        <div class={styles.monitorCol}>
          {/* Stato identità dispositivo */}
          <div class={`${styles.subBlock} ${identityAlert ? styles.subBlockCritical : ''}`}>
            <div class={styles.subHead}>
              <span class="label-tech">IDENTITÀ DISPOSITIVO</span>
              <span
                class={`${styles.inlineBadge} mono`}
                style={{
                  color: data.identityOk ? 'var(--energy-float)' : 'var(--risk-critical)',
                  borderColor: data.identityOk ? 'var(--energy-float)' : 'var(--risk-critical)',
                }}
              >
                {data.identityOk ? 'CONFERMATA' : 'NON CONFERMATA'}
              </span>
            </div>

            <p class={styles.subCopy}>
              {data.identityOk
                ? 'I parametri e i totalizzatori ricevuti sono coerenti con il regolatore atteso.'
                : 'Il regolatore sembra diverso dall’istantanea salvata: comandi e automazioni restano sospesi finché un admin non conferma.'}
            </p>

            {identityError && <p class={styles.inlineError}>{identityError}</p>}
            {identityFeedback && <p class={styles.inlineOk}>{identityFeedback}</p>}

            {capabilities.identityConfirmSupported ? (
              <div class={styles.identityActionRow}>
                {isAdmin ? (
                  <button
                    type="button"
                    class={identityAlert ? styles.btnCritical : styles.actionBtn}
                    onClick={onConfirmIdentity}
                    disabled={confirmingIdentity || !identityAlert}
                    title={
                      identityAlert
                        ? 'Conferma il regolatore corrente e sblocca le automazioni'
                        : 'Identità già confermata'
                    }
                  >
                    {confirmingIdentity ? 'Conferma in corso…' : 'Conferma identità'}
                  </button>
                ) : (
                  <span class={`${styles.roleHint} mono`}>
                    Conferma identità riservata ad Admin
                  </span>
                )}
              </div>
            ) : (
              identityAlert && (
                <div class={`${styles.pendingSlot} mono`}>
                  Azione «Conferma identità» in arrivo con be-83
                </div>
              )
            )}
          </div>

          {/* Contatori intrusi e connessioni rifiutate */}
          <div class={styles.securityMatrix}>
            <div class={`${styles.secCell} ${hasIntruders ? styles.secCellCritical : ''}`}>
              <span class="label-tech">INTRUSI</span>
              <span
                class={`${styles.secValue} tnum`}
                style={{ color: hasIntruders ? 'var(--risk-critical)' : 'var(--ink-primary)' }}
              >
                {data.intruders}
              </span>
              <span class={styles.secNote}>Connessioni parallele chiuse</span>
            </div>

            <div class={`${styles.secCell} ${hasRejected ? styles.secCellWarn : ''}`}>
              <span class="label-tech">RIFIUTATE</span>
              <span
                class={`${styles.secValue} tnum`}
                style={{ color: hasRejected ? 'var(--risk-caution)' : 'var(--ink-primary)' }}
              >
                {data.rejected}
              </span>
              <span class={styles.secNote}>TCP senza registrazione Elfin</span>
            </div>
          </div>

          {/* Info Servizio & Dispositivo */}
          <div class={styles.subBlock}>
            <div class={styles.subHead}>
              <span class="label-tech">SERVIZIO & HARDWARE</span>
              {capabilities.deviceInfoSupported && capabilities.deviceInfoRefreshSupported && isOperator && (
                <button
                  type="button"
                  class={styles.miniBtn}
                  onClick={onRefreshDeviceInfo}
                  disabled={deviceInfoRefreshing}
                >
                  {deviceInfoRefreshing ? 'Rilettura…' : 'Rileggi B1'}
                </button>
              )}
            </div>

            <div class={styles.metaGrid}>
              <div class={styles.metaCell}>
                <span class="label-tech">SERVIZIO</span>
                <span class={`${styles.metaVal} mono`}>
                  {meta ? `${meta.name} v${meta.version}` : '—'}
                </span>
              </div>
              <div class={styles.metaCell}>
                <span class="label-tech">FUSO ORARIO</span>
                <span class={`${styles.metaVal} mono`}>{meta?.tz || '—'}</span>
              </div>
              <div class={styles.metaCell}>
                <span class="label-tech">AVVIO</span>
                <span class={`${styles.metaVal} tnum`}>
                  {meta?.started_at ? fmtDateTime(meta.started_at) : '—'}
                </span>
              </div>
              <div class={styles.metaCell}>
                <span class="label-tech">UPTIME</span>
                <span class={`${styles.metaVal} tnum`}>
                  <LiveServiceUptime startedAt={meta?.started_at} />
                </span>
              </div>
            </div>

            {capabilities.deviceInfoSupported ? (
              <div class={styles.deviceInfoBox}>
                {deviceInfoLoading ? (
                  <span class={`${styles.pendingSlot} mono`}>Lettura info hardware B1…</span>
                ) : deviceInfoError ? (
                  <span class={styles.inlineError}>{deviceInfoError}</span>
                ) : deviceInfo ? (
                  <div class={styles.metaGrid}>
                    <div class={styles.metaCell}>
                      <span class="label-tech">MODELLO</span>
                      <span class={`${styles.metaVal} mono`}>{deviceInfo.model || '—'}</span>
                    </div>
                    <div class={styles.metaCell}>
                      <span class="label-tech">SERIALE</span>
                      <span class={`${styles.metaVal} mono`}>{deviceInfo.serial || '—'}</span>
                    </div>
                    <div class={styles.metaCell}>
                      <span class="label-tech">FIRMWARE</span>
                      <span class={`${styles.metaVal} mono`}>{deviceInfo.firmware || '—'}</span>
                    </div>
                    <div class={styles.metaCell}>
                      <span class="label-tech">HARDWARE</span>
                      <span class={`${styles.metaVal} mono`}>
                        {deviceInfo.hardware || '—'}
                        <LiveRelativeAge ts={deviceInfo.updated_at} />
                      </span>
                    </div>
                  </div>
                ) : (
                  <span class={`${styles.pendingSlot} mono`}>Nessun dato hardware B1 disponibile</span>
                )}
              </div>
            ) : (
              <div class={`${styles.pendingSlot} mono`}>
                Info hardware B1 in arrivo con be-80
              </div>
            )}
          </div>
        </div>

        {/* Colonna destra: Budget SIM TX/RX e Integrità Frame */}
        <div class={styles.monitorCol}>
          {/* Traffico SIM */}
          <div class={styles.subBlock}>
            <div class={styles.subHead}>
              <span class="label-tech">TRAFFICO SIM · SESSIONE BUS</span>
              <span class={`${styles.totalBytes} tnum`}>{fmtBytes(data.totalBytes)}</span>
            </div>

            <div class={styles.meterWrap}>
              <div class={styles.splitBar} role="img" aria-label={`TX ${data.txPct}% RX ${data.rxPct}%`}>
                {data.totalBytes > 0 ? (
                  <>
                    {data.txBytes > 0 && (
                      <div
                        class={styles.barSegmentTx}
                        style={{ width: `${data.txPct}%` }}
                      />
                    )}
                    {data.rxBytes > 0 && (
                      <div
                        class={styles.barSegmentRx}
                        style={{ width: `${data.rxPct}%` }}
                      />
                    )}
                  </>
                ) : (
                  <div class={styles.barEmpty} />
                )}
              </div>
              <div class={styles.rulerTicks} aria-hidden="true">
                <span class="tnum">0%</span>
                <span class="tnum">25%</span>
                <span class="tnum">50%</span>
                <span class="tnum">75%</span>
                <span class="tnum">100%</span>
              </div>
            </div>

            <div class={styles.trafficSplitRow}>
              <div class={styles.trafficSide}>
                <div class={styles.trafficLabel}>
                  <span class={styles.dirDotTx} />
                  <span class="label-tech">TX · UPLINK</span>
                </div>
                <div class={`${styles.trafficVal} tnum`}>{fmtBytes(data.txBytes)}</div>
                <div class={`${styles.trafficPct} tnum`}>{data.txPct.toFixed(1)}%</div>
              </div>
              <div class={styles.trafficSide}>
                <div class={styles.trafficLabel}>
                  <span class={styles.dirDotRx} />
                  <span class="label-tech">RX · DOWNLINK</span>
                </div>
                <div class={`${styles.trafficVal} tnum`}>{fmtBytes(data.rxBytes)}</div>
                <div class={`${styles.trafficPct} tnum`}>{data.rxPct.toFixed(1)}%</div>
              </div>
            </div>
          </div>

          {/* Integrità Frame RS485 */}
          <div class={styles.subBlock}>
            <div class={styles.subHead}>
              <span class="label-tech">INTEGRITÀ FRAME (ANELLO RECENTE)</span>
              <span class={`${styles.rateBadge} tnum`}>
                {data.okRatePct !== null ? `${data.okRatePct.toFixed(1)}% OK` : '—'}
              </span>
            </div>

            <div class={styles.splitBar} aria-label="Distribuzione esiti frame nell'anello recente">
              {framesTotal > 0 ? (
                <>
                  {data.framesOk > 0 && (
                    <div class={styles.barOk} style={{ width: `${pct(data.framesOk)}%` }} />
                  )}
                  {data.framesTimeout > 0 && (
                    <div class={styles.barTimeout} style={{ width: `${pct(data.framesTimeout)}%` }} />
                  )}
                  {data.framesChecksum > 0 && (
                    <div class={styles.barChecksum} style={{ width: `${pct(data.framesChecksum)}%` }} />
                  )}
                  {data.framesResync > 0 && (
                    <div class={styles.barResync} style={{ width: `${pct(data.framesResync)}%` }} />
                  )}
                </>
              ) : (
                <div class={styles.barEmpty} />
              )}
            </div>

            <div class={styles.integrityMatrix}>
              <div class={styles.intCell}>
                <span class="label-tech">OK</span>
                <span class={`${styles.intCount} tnum`} style={{ color: 'var(--energy-float)' }}>
                  {data.framesOk}
                </span>
              </div>
              <div class={styles.intCell}>
                <span class="label-tech">TIMEOUT</span>
                <span
                  class={`${styles.intCount} tnum`}
                  style={{ color: data.framesTimeout > 0 ? 'var(--risk-caution)' : 'var(--ink-secondary)' }}
                >
                  {data.framesTimeout}
                </span>
              </div>
              <div class={styles.intCell}>
                <span class="label-tech">CHECKSUM</span>
                <span
                  class={`${styles.intCount} tnum`}
                  style={{ color: data.framesChecksum > 0 ? 'var(--risk-danger)' : 'var(--ink-secondary)' }}
                >
                  {data.framesChecksum}
                </span>
              </div>
              <div class={styles.intCell}>
                <span class="label-tech">RESYNC</span>
                <span
                  class={`${styles.intCount} tnum`}
                  style={{ color: data.framesResync > 0 ? 'var(--risk-critical)' : 'var(--ink-secondary)' }}
                >
                  {data.framesResync}
                </span>
              </div>
            </div>
            <div class={`${styles.ringNote} mono`}>
              Totale anello: {framesTotal} frame campionati · non cumulativo dall'avvio
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
