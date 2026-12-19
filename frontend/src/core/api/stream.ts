import { authToken, emitUnauthorized } from '../auth/token';
import type { Schemas } from './types';

export type StreamConnectionState =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'paused_hidden';

export interface StreamCallbacks {
  onEvent: (event: Schemas['StreamEvent']) => void;
  onResync: (data: Schemas['ResyncEventData']) => void;
  onStateChange: (state: StreamConnectionState) => void;
}

const TOPICS = 'sample,link,settings,action,alert,rule';

/**
 * Client SSE su `fetch` con supporto header Authorization, Last-Event-ID,
 * sospensione immediata quando la pagina è nascosta e backoff di riconnessione.
 */
export class MpptStream {
  private callbacks: StreamCallbacks;
  private live = false;
  private running = false;
  private lastEventId: string | null = null;
  private abort: AbortController | null = null;
  private retryTimer: number | null = null;
  private retryAttempt = 0;

  constructor(callbacks: StreamCallbacks) {
    this.callbacks = callbacks;
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  start(live: boolean): void {
    this.live = live;
    this.running = true;
    this.retryAttempt = 0;
    if (document.hidden) {
      this.callbacks.onStateChange('paused_hidden');
      return;
    }
    this.connect();
  }

  setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    if (this.running && !document.hidden) {
      this.disconnectSocket();
      this.connect();
    }
  }

  stop(): void {
    this.running = false;
    this.disconnectSocket();
    this.callbacks.onStateChange('idle');
  }

  destroy(): void {
    this.stop();
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }

  private handleVisibility = (): void => {
    if (!this.running) return;
    if (document.hidden) {
      this.disconnectSocket();
      this.callbacks.onStateChange('paused_hidden');
    } else {
      this.retryAttempt = 0;
      this.connect();
    }
  };

  private disconnectSocket(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.abort) {
      this.abort.abort();
      this.abort = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || document.hidden) return;
    const delayMs = Math.min(15000, 1000 * 2 ** Math.min(this.retryAttempt, 4));
    this.retryAttempt += 1;
    this.callbacks.onStateChange('reconnecting');
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.running && !document.hidden) {
        this.connect();
      }
    }, delayMs);
  }

  private async connect(): Promise<void> {
    this.disconnectSocket();
    const token = authToken.value;
    if (!token || document.hidden || !this.running) return;

    const controller = new AbortController();
    this.abort = controller;
    this.callbacks.onStateChange(this.retryAttempt > 0 ? 'reconnecting' : 'connecting');

    const headers = new Headers({
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    });
    if (this.lastEventId) {
      headers.set('Last-Event-ID', this.lastEventId);
    }

    const url = `/api/v1/stream?topics=${TOPICS}${this.live ? '&live=1' : ''}`;

    try {
      const res = await fetch(url, {
        headers,
        signal: controller.signal,
        cache: 'no-store',
      });

      if (res.status === 401) {
        emitUnauthorized();
        this.stop();
        return;
      }

      if (!res.ok || !res.body) {
        this.scheduleReconnect();
        return;
      }

      this.retryAttempt = 0;
      this.callbacks.onStateChange('open');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let evType = 'message';
      let evId: string | null = null;
      let dataLines: string[] = [];

      const flushEvent = () => {
        if (dataLines.length === 0) {
          evType = 'message';
          evId = null;
          return;
        }
        const rawData = dataLines.join('\n');
        dataLines = [];
        if (evId) {
          this.lastEventId = evId;
        }
        try {
          const parsedData = JSON.parse(rawData);
          if (evType === 'resync') {
            this.callbacks.onResync(parsedData as Schemas['ResyncEventData']);
          } else {
            const eventObj = {
              event: evType,
              id: evId ? Number(evId) : 0,
              data: parsedData,
            } as Schemas['StreamEvent'];
            this.callbacks.onEvent(eventObj);
          }
        } catch {
          // Ignora frame JSON malformati
        }
        evType = 'message';
        evId = null;
      };

      while (this.running && !controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          let line = buffer.slice(0, nlIdx);
          buffer = buffer.slice(nlIdx + 1);
          if (line.endsWith('\r')) {
            line = line.slice(0, -1);
          }

          if (line === '') {
            flushEvent();
          } else if (line.startsWith(':')) {
            // Commento keepalive SSE
          } else {
            const colon = line.indexOf(':');
            const field = colon === -1 ? line : line.slice(0, colon);
            let val = colon === -1 ? '' : line.slice(colon + 1);
            if (val.startsWith(' ')) val = val.slice(1);
            if (field === 'event') evType = val;
            else if (field === 'id') evId = val;
            else if (field === 'data') dataLines.push(val);
          }
          nlIdx = buffer.indexOf('\n');
        }
      }

      if (this.running && !controller.signal.aborted) {
        this.scheduleReconnect();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (this.running && !document.hidden) {
        this.scheduleReconnect();
      }
    }
  }
}
