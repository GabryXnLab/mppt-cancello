import { useMemo, useState } from 'preact/hooks';
import {
  compareTxRx,
  decodeAmpinvtFrame,
  type ChipRole,
  type DecodedFrame,
} from './frameDecoder';
import styles from './ActionsLogSection.module.css';

interface FrameDecoderPanelProps {
  tx: string | null;
  rx: string | null;
  detailLoading: boolean;
  detailError: string | null;
  detailApiAvailable: boolean;
}

function chipRoleClass(role: ChipRole): string {
  switch (role) {
    case 'addr':
      return styles.chipAddr;
    case 'cmd':
      return styles.chipCmd;
    case 'code':
      return styles.chipCode;
    case 'payload':
      return styles.chipPayload;
    case 'checksum_ok':
      return styles.chipChkOk;
    case 'checksum_err':
    case 'error':
      return styles.chipChkErr;
  }
}

function comparisonToneClass(tone: 'ok' | 'warn' | 'err' | 'muted'): string {
  switch (tone) {
    case 'ok':
      return styles.cmpOk;
    case 'warn':
      return styles.cmpWarn;
    case 'err':
      return styles.cmpErr;
    case 'muted':
      return styles.cmpMuted;
  }
}

function SingleFrameBlock({ frame }: { frame: DecodedFrame }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(frame.normalizedHex).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      },
      () => {
        // Ignora rifiuto clipboard
      },
    );
  };

  return (
    <div class={styles.frameBlock}>
      <div class={styles.frameBlockHead}>
        <div class={styles.frameDirCluster}>
          <span
            class={`${styles.frameDirTag} ${frame.direction === 'tx' ? styles.frameDirTx : styles.frameDirRx} mono`}
          >
            {frame.direction === 'tx' ? 'TX → BUS' : 'RX ← MPPT'}
          </span>
          <span class={`${styles.frameByteCount} tnum`}>{frame.byteCount} B</span>
          <span class={styles.frameSummaryText}>{frame.summary}</span>
        </div>

        <div class={styles.frameMetaRight}>
          {frame.actualChecksum !== null && (
            <span
              class={`${styles.chkPill} ${frame.checksumOk ? styles.chkPillOk : styles.chkPillErr} tnum`}
            >
              {frame.checksumOk ? 'CHK OK' : 'CHK ERR'}
            </span>
          )}
          <button type="button" class={styles.copyHexBtn} onClick={handleCopy}>
            {copied ? 'Copiato' : 'Copia hex'}
          </button>
        </div>
      </div>

      <div class={`${styles.rawHexBar} tnum`} aria-label={`Esadecimale ${frame.direction.toUpperCase()}`}>
        {frame.normalizedHex}
      </div>

      <div class={styles.chipGrid}>
        {frame.chips.map((chip) => (
          <div key={chip.id} class={`${styles.byteChip} ${chipRoleClass(chip.role)}`}>
            <div class={styles.byteChipTop}>
              <span class={`${styles.byteOffset} tnum`}>{chip.offsetLabel}</span>
              <span class={styles.byteRoleLabel}>{chip.fieldLabel}</span>
            </div>
            <div class={`${styles.byteHexVal} tnum`}>{chip.hex}</div>
            <div class={styles.byteMeaning}>{chip.meaning}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function FrameDecoderPanel({
  tx,
  rx,
  detailLoading,
  detailError,
  detailApiAvailable,
}: FrameDecoderPanelProps) {
  const decodedTx = useMemo(() => decodeAmpinvtFrame(tx, 'tx'), [tx]);
  const decodedRx = useMemo(() => decodeAmpinvtFrame(rx, 'rx'), [rx]);
  const cmp = useMemo(() => compareTxRx(decodedTx, decodedRx), [decodedTx, decodedRx]);

  return (
    <div class={styles.decoderBox}>
      <div class={styles.decoderHeader}>
        <span class="label-tech">DECODIFICA FRAME AMPINVT TX / RX</span>
        <span class={`${styles.cmpPill} ${comparisonToneClass(cmp.tone)}`}>{cmp.label}</span>
      </div>

      {detailLoading && (
        <div class={styles.decoderHint}>Caricamento frame esadecimali dal dettaglio azione…</div>
      )}

      {detailError && <div class={styles.decoderErr}>{detailError}</div>}

      {!decodedTx && !decodedRx ? (
        <div class={styles.decoderEmpty}>
          <span>
            {detailApiAvailable
              ? 'Nessun frame RS485 trasmesso o archiviato per questa riga.'
              : 'Nessun frame TX/RX presente su questa riga (azione fermata dalle guardie o non ancora disponibile in lista).'}
          </span>
        </div>
      ) : (
        <div class={styles.framesStack}>
          {decodedTx && <SingleFrameBlock frame={decodedTx} />}
          {decodedRx ? (
            <SingleFrameBlock frame={decodedRx} />
          ) : (
            <div class={styles.rxAbsentStrip}>
              <span class={`${styles.frameDirTag} ${styles.frameDirRx} mono`}>RX ← MPPT</span>
              <span class={styles.rxAbsentText}>
                Nessun frame RX ricevuto dal regolatore (timeout, link giù o azione rifiutata prima del bus).
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
