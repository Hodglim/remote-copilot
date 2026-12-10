import { useEffect, useState } from 'preact/hooks';
import type { AppState } from '../shared/types';
import { applyServerMsg, type ClientMsg, type ServerMsg } from '../shared/protocol';

export interface Store {
  state: AppState | null;
  /** True once the current connection's snapshot has arrived (state is live); false while (re)connecting. */
  online: boolean;
  lastError: { message: string; at: number } | null;
  /** Latest values for rpns watched via mapWatch (mapping page only). */
  mappingValues: Record<string, number | null>;
  send(msg: ClientMsg): void;
  subscribe(fn: () => void): () => void;
}

interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: any) => void;
}

const BACKOFF_MS = [1000, 2000, 4000, 5000];

export function createStore(
  url: string,
  WS: typeof WebSocket = WebSocket,
  timers: Timers = { setTimeout: (f, m) => setTimeout(f, m), clearTimeout: (h) => clearTimeout(h) },
): Store {
  const listeners = new Set<() => void>();
  let ws: WebSocket | null = null;
  let attempt = 0;
  let timer: unknown = null;
  let stopped = false;

  const notify = () => listeners.forEach((fn) => fn());

  const store: Store = {
    state: null,
    online: false,
    lastError: null,
    mappingValues: {},
    send(msg) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };

  function connect() {
    const sock = new WS(url);
    ws = sock;
    sock.onopen = () => {
      attempt = 0;
      // Not online yet: until this connection's snapshot arrives, store.state is from before the drop.
    };
    sock.onmessage = (ev) => {
      let msg: ServerMsg;
      try { msg = JSON.parse(String(ev.data)) as ServerMsg; } catch { return; }
      if (msg.type === 'error') store.lastError = { message: msg.message, at: Date.now() };
      if (msg.type === 'mappingValues') store.mappingValues = { ...store.mappingValues, ...msg.values };
      store.state = applyServerMsg(store.state, msg);
      if (msg.type === 'snapshot') store.online = true;
      notify();
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      ws = null;
      store.online = false;
      store.mappingValues = {};
      notify();
      if (ev.code === 4401) {
        stopped = true;
        location.assign('/login');
        return;
      }
      if (stopped) return;
      const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
      attempt++;
      timer = timers.setTimeout(connect, delay);
    };
    sock.onerror = () => { /* close follows */ };
  }

  connect();
  return store;
}

/** Re-renders the component on every store change. */
export function useStore(store: Store): Store {
  const [, setTick] = useState(0);
  useEffect(() => store.subscribe(() => setTick((n) => n + 1)), [store]);
  return store;
}
