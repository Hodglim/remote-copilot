// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createStore } from '../../src/web/store';
import type { AppState } from '../../src/shared/types';

class FakeWS {
  static instances: FakeWS[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  readyState = 0;
  constructor(public url: string) { FakeWS.instances.push(this); }
  send(d: string) { this.sent.push(d); }
  close() {}
  open() { this.readyState = 1; this.onopen?.(); }
  msg(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
}

const state = (clients = 1): AppState => ({
  sim: 'connected', aircraft: { title: null, mapId: null }, telemetry: null,
  controls: { defs: [], states: {} }, checklists: { activeId: null, lists: [] },
  route: { route: null, error: null, loading: false }, clients,
});

const WS = FakeWS as unknown as typeof WebSocket;

beforeEach(() => { FakeWS.instances = []; vi.useFakeTimers(); });

describe('store', () => {
  it('applies snapshot then update', () => {
    const store = createStore('ws://x/ws', WS);
    const fn = vi.fn();
    store.subscribe(fn);
    const ws = FakeWS.instances[0]!;
    ws.open();
    expect(store.online).toBe(false); // not live until the snapshot arrives
    ws.msg({ type: 'snapshot', state: state(1) });
    expect(store.online).toBe(true);
    expect(store.state?.clients).toBe(1);
    ws.msg({ type: 'update', partial: { clients: 3 } });
    expect(store.state?.clients).toBe(3);
    expect(fn).toHaveBeenCalled();
    store.send({ type: 'resetChecklists' });
    expect(JSON.parse(ws.sent[0]!)).toEqual({ type: 'resetChecklists' });
  });

  it('marks offline and reconnects', () => {
    const store = createStore('ws://x/ws', WS);
    FakeWS.instances[0]!.open();
    FakeWS.instances[0]!.drop();
    expect(store.online).toBe(false);
    vi.advanceTimersByTime(999);
    expect(FakeWS.instances.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(FakeWS.instances.length).toBe(2);
    FakeWS.instances[1]!.drop();
    vi.advanceTimersByTime(1999);
    expect(FakeWS.instances.length).toBe(2);
    vi.advanceTimersByTime(1);
    expect(FakeWS.instances.length).toBe(3);
    FakeWS.instances[2]!.drop();
    vi.advanceTimersByTime(4000);
    expect(FakeWS.instances.length).toBe(4);
    FakeWS.instances[3]!.drop();
    vi.advanceTimersByTime(5000);
    expect(FakeWS.instances.length).toBe(5);
  });

  it('after a reconnect stays offline (stale state hidden) until the fresh snapshot arrives', () => {
    const store = createStore('ws://x/ws', WS);
    const a = FakeWS.instances[0]!;
    a.open();
    a.msg({ type: 'snapshot', state: state(1) });
    expect(store.online).toBe(true);
    a.drop();
    expect(store.online).toBe(false);
    vi.advanceTimersByTime(1000);
    const b = FakeWS.instances[1]!;
    const seen: boolean[] = [];
    store.subscribe(() => seen.push(store.online));
    b.open();
    expect(store.online).toBe(false);
    expect(seen.every((o) => !o)).toBe(true);
    b.msg({ type: 'snapshot', state: state(4) });
    expect(store.online).toBe(true);
    expect(store.state?.clients).toBe(4);
  });

  it('4401 close redirects to login', () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { assign }, configurable: true });
    createStore('ws://x/ws', WS);
    FakeWS.instances[0]!.drop(4401);
    expect(assign).toHaveBeenCalledWith('/login');
    vi.advanceTimersByTime(10000);
    expect(FakeWS.instances.length).toBe(1);
  });

  it('exposes the latest server error', () => {
    const store = createStore('ws://x/ws', WS);
    const ws = FakeWS.instances[0]!;
    ws.open();
    expect(store.lastError).toBeNull();
    ws.msg({ type: 'error', message: 'nope' });
    expect(store.lastError?.message).toBe('nope');
  });

  it('merges mappingValues without touching state, and clears them on disconnect', () => {
    const store = createStore('ws://x/ws', WS);
    const ws = FakeWS.instances[0]!;
    ws.open();
    ws.msg({ type: 'snapshot', state: state(1) });
    ws.msg({ type: 'mappingValues', values: { a: 1 } });
    ws.msg({ type: 'mappingValues', values: { b: 2 } });
    expect(store.mappingValues).toEqual({ a: 1, b: 2 });
    expect(store.state).toEqual(state(1));
    ws.drop();
    expect(store.mappingValues).toEqual({});
  });
});
