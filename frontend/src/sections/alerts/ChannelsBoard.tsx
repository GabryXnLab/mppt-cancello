import { fmtTime } from '@/core/format';
import type { NotifyChannelConfig, Schemas } from '@/core/api/types';
import {
  channelDisplayName,
  DEFAULT_PREDISPOSED_CHANNELS,
  PRIORITY_META,
  PRIORITY_ORDER,
  roleLabelIt,
  type AlertApiCapabilities,
} from './alertsData';
import styles from './AlertsSection.module.css';

interface ChannelsBoardProps {
  isAdmin: boolean;
  currentRole: string | null;
  capabilities: AlertApiCapabilities;
  pingBusy: boolean;
  pingPulseKey: number;
  pingResult: Schemas['NotifyTest'] | null;
  pingAt: number | null;
  pingNotice: string | null;
  pingError: string | null;
  onSendTest: () => void;
  channelsLoading: boolean;
  channelsError: string | null;
  channelDrafts: NotifyChannelConfig[];
  channelsDirty: boolean;
  channelsSaving: boolean;
  channelsSavedMsg: string | null;
  onToggleChannel: (channel: string, enabled: boolean) => void;
  onChangeChannelPriority: (channel: string, priority: Schemas['Priority']) => void;
  onSaveChannels: () => void;
  reduceMotion: boolean;
}

export function ChannelsBoard({
  isAdmin,
  currentRole,
  capabilities,
  pingBusy,
  pingPulseKey,
  pingResult,
  pingAt,
  pingNotice,
  pingError,
  onSendTest,
  channelsLoading,
  channelsError,
  channelDrafts,
  channelsDirty,
  channelsSaving,
  channelsSavedMsg,
  onToggleChannel,
  onChangeChannelPriority,
  onSaveChannels,
  reduceMotion,
}: ChannelsBoardProps) {
  const pingTone = pingBusy
    ? 'var(--energy-absorb)'
    : pingError
      ? 'var(--risk-critical)'
      : pingResult
        ? pingResult.ok
          ? 'var(--energy-float)'
          : 'var(--risk-critical)'
        : 'var(--ink-muted)';

  const channelResultMap = new Map<string, Schemas['NotifyChannel']>();
  if (pingResult) {
    for (const ch of pingResult.channels) {
      channelResultMap.set(ch.channel.toLowerCase(), ch);
    }
  }

  return (
    <aside class={styles.channelsPanel} aria-label="Plancia ping canali e notifiche">
      <div class={styles.panelHead}>
        <div>
          <div class="label-tech">PLANCIA PING CANALI</div>
          <h2 class={styles.panelTitle}>Notifiche &amp; prova</h2>
        </div>

        <div
          key={pingPulseKey}
          class={`${styles.pingBeacon} ${reduceMotion ? styles.noMotion : ''}`}
          style={{ '--ping-tone': pingTone } as Record<string, string>}
          aria-hidden="true"
        >
          {!reduceMotion && (pingBusy || pingPulseKey > 0) && (
            <>
              <span class={`${styles.pingWave} ${pingBusy ? styles.pingWaveLoop : styles.pingWaveOnce}`} />
              <span class={`${styles.pingWave} ${styles.pingWaveDelay} ${pingBusy ? styles.pingWaveLoop : styles.pingWaveOnce}`} />
            </>
          )}
          <span class={styles.pingCore} />
        </div>
      </div>

      {/* Modulo 1: Messaggio di prova */}
      <div class={styles.pingBox}>
        <p class={styles.pingDesc}>
          Invia un ping immediato su tutti i canali attivi del server (escluso da deduplica e senza aprire episodi nel registro).
        </p>

        <button
          type="button"
          class={styles.pingBtn}
          onClick={onSendTest}
          disabled={!isAdmin || pingBusy}
        >
          <span class={styles.pingBtnDot} aria-hidden="true" />
          <span>{pingBusy ? 'Invio ping in corso…' : 'Invia messaggio di prova'}</span>
        </button>

        {!isAdmin && (
          <div class={styles.roleHint}>
            Invio riservato al ruolo <strong>Admin</strong> (sessione attuale: {roleLabelIt(currentRole)}).
          </div>
        )}

        {pingNotice && (
          <div class={styles.pingNoticeBox} role="status">
            {pingNotice}
          </div>
        )}

        {pingError && (
          <div class={styles.pingErrorBox} role="alert">
            {pingError}
          </div>
        )}

        {pingResult && (
          <div class={styles.pingResults} aria-live="polite">
            <div class={styles.pingSummaryRow}>
              <span class="label-tech">
                ESITO PING · {pingResult.ok ? 'TUTTI OK' : 'ANOMALIA CONSEGNA'}
              </span>
              {pingAt && <span class={`${styles.pingTime} tnum`}>{fmtTime(pingAt)}</span>}
            </div>

            <ul class={styles.pingChannelList}>
              {pingResult.channels.map((ch) => (
                <li key={ch.channel} class={styles.pingChannelRow}>
                  <div class={styles.pingChannelTop}>
                    <span class={styles.pingChannelName}>{channelDisplayName(ch.channel)}</span>
                    <span
                      class={`${styles.pingStatusBadge} ${
                        ch.ok ? styles.pingOk : styles.pingFail
                      }`}
                    >
                      {ch.ok ? 'OK' : 'ERRORE'}
                    </span>
                  </div>
                  {!ch.ok && (
                    <div class={`${styles.pingErrDetail} mono`}>
                      {ch.error || 'Consegna fallita senza dettaglio.'}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Modulo 2: Canali di notifica (be-79) */}
      <div class={styles.channelsConfigBox}>
        <div class={styles.configHeadRow}>
          <span class="label-tech">CANALI DI NOTIFICA · NTFY &amp; TELEGRAM</span>
          {!capabilities.channelsSupported && (
            <span class={`${styles.tagPending} mono`}>be-79</span>
          )}
        </div>

        {capabilities.channelsSupported ? (
          <>
            {channelsLoading ? (
              <div class={styles.configNote}>Lettura configurazione canali in corso…</div>
            ) : channelsError ? (
              <div class={styles.pingErrorBox} role="alert">
                {channelsError}
              </div>
            ) : (
              <>
                <div class={styles.channelCards}>
                  {channelDrafts.map((ch) => {
                    const lastPing = channelResultMap.get(ch.channel.toLowerCase());
                    const prioMeta = PRIORITY_META[ch.min_priority] ?? PRIORITY_META.default;
                    return (
                      <div key={ch.channel} class={styles.channelConfigRow}>
                        <div class={styles.channelConfigTop}>
                          <div>
                            <div class={styles.channelNameLine}>
                              <span class={styles.channelName}>
                                {channelDisplayName(ch.channel)}
                              </span>
                              {lastPing && (
                                <span
                                  class={`${styles.miniPingTag} ${
                                    lastPing.ok ? styles.pingOk : styles.pingFail
                                  }`}
                                >
                                  {lastPing.ok ? 'OK' : 'ERR'}
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={ch.enabled}
                            class={`${styles.switchBtn} ${ch.enabled ? styles.switchOn : ''}`}
                            disabled={!isAdmin || channelsSaving}
                            onClick={() => onToggleChannel(ch.channel, !ch.enabled)}
                          >
                            <span class={styles.switchThumb} />
                            <span class={styles.switchText}>{ch.enabled ? 'ON' : 'OFF'}</span>
                          </button>
                        </div>

                        <label class={styles.prioField}>
                          <span class="label-tech">Priorità minima</span>
                          <div class={styles.selectWrap}>
                            <span
                              class={styles.prioDot}
                              style={{ backgroundColor: prioMeta.colorVar }}
                              aria-hidden="true"
                            />
                            <select
                              class={styles.prioSelect}
                              value={ch.min_priority}
                              disabled={!isAdmin || channelsSaving}
                              onChange={(e) =>
                                onChangeChannelPriority(
                                  ch.channel,
                                  (e.currentTarget as HTMLSelectElement).value as Schemas['Priority'],
                                )
                              }
                            >
                              {PRIORITY_ORDER.map((p) => (
                                <option key={p} value={p}>
                                  {PRIORITY_META[p].label} ({p})
                                </option>
                              ))}
                            </select>
                          </div>
                        </label>
                      </div>
                    );
                  })}
                </div>

                {isAdmin ? (
                  <div class={styles.saveBar}>
                    <button
                      type="button"
                      class={styles.actionBtn}
                      disabled={!channelsDirty || channelsSaving}
                      onClick={onSaveChannels}
                    >
                      {channelsSaving ? 'Salvo…' : 'Salva canali'}
                    </button>
                    {channelsSavedMsg && (
                      <span class={styles.savedHint} role="status">
                        {channelsSavedMsg}
                      </span>
                    )}
                  </div>
                ) : (
                  <p class={styles.configNote}>
                    Visualizzazione in sola lettura: la modifica dei canali richiede ruolo Admin.
                  </p>
                )}
              </>
            )}
          </>
        ) : (
          <div class={styles.predisposedWrap}>
            <div class={styles.channelCards}>
              {DEFAULT_PREDISPOSED_CHANNELS.map((item) => {
                const lastPing = channelResultMap.get(item.channel);
                return (
                  <div key={item.channel} class={`${styles.channelConfigRow} ${styles.channelReadonly}`}>
                    <div class={styles.channelConfigTop}>
                      <div>
                        <div class={styles.channelNameLine}>
                          <span class={styles.channelName}>{item.displayName}</span>
                          {lastPing && (
                            <span
                              class={`${styles.miniPingTag} ${
                                lastPing.ok ? styles.pingOk : styles.pingFail
                              }`}
                            >
                              {lastPing.ok ? 'OK' : 'ERR'}
                            </span>
                          )}
                        </div>
                        <div class={styles.channelHint}>{item.transportHint}</div>
                      </div>

                      <span class={styles.readonlyPill}>Sola lettura</span>
                    </div>

                    <div class={styles.readonlyMetaGrid}>
                      <div>
                        <span class="label-tech">Stato</span>
                        <div class={styles.readonlyVal}>Gestito da avvio servizio</div>
                      </div>
                      <div>
                        <span class="label-tech">Priorità minima</span>
                        <div class={styles.readonlyVal}>Tutte le priorità (predefinita)</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div class={styles.pendingBanner} role="note">
              <span class={styles.pendingDot} aria-hidden="true" />
              <span>Configurazione canali ntfy/Telegram in arrivo con be-79</span>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
