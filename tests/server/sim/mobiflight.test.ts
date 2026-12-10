import { describe, it, expect, vi, afterEach } from 'vitest';
import { MobiFlightClient } from '../../../src/server/sim/mobiflight';
import { FakeTransport } from './fakeTransport';

const flush = () => new Promise<void>(r => setImmediate(r));
const CMD = 'RemoteCopilot.Command';
const RESP = 'RemoteCopilot.Response';
const LVARS = 'RemoteCopilot.LVars';

async function ready(t: FakeTransport, mf: MobiFlightClient): Promise<void> {
  const p = mf.connect();
  await flush();
  t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
  await p;
}

describe('MobiFlightClient', () => {
  it('connect writes Clients.Add and resolves on Finished', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    let resolved = false; let readyEvents = 0;
    mf.on('ready', () => { readyEvents++; });
    const p = mf.connect().then(() => { resolved = true; });
    await flush();
    expect(t.written('MobiFlight.Command')).toEqual(['MF.DummyCmd', 'MF.Clients.Add.RemoteCopilot']);
    expect(t.sizes.get('MobiFlight.Command')).toBe(1024);
    expect(t.sizes.get('MobiFlight.Response')).toBe(1024);
    t.respond('MobiFlight.Response', 'MF.Clients.Add.SomeoneElse.Finished');
    await flush();
    expect(resolved).toBe(false);
    t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
    await p;
    expect(resolved).toBe(true);
    expect(readyEvents).toBe(1);
    expect(mf.isReady).toBe(true);
    expect(t.sizes.get(CMD)).toBe(1024);
    expect(t.sizes.get(RESP)).toBe(1024);
    expect(t.sizes.get(LVARS)).toBe(4096);
  });

  it('connect called again while pending re-sends the handshake and shares the promise', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    const p1 = mf.connect(); await flush();
    const p2 = mf.connect(); await flush();
    expect(p2).toBe(p1);
    expect(t.written('MobiFlight.Command')).toEqual([
      'MF.DummyCmd', 'MF.Clients.Add.RemoteCopilot', 'MF.DummyCmd', 'MF.Clients.Add.RemoteCopilot',
    ]);
    t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
    await p1;
  });

  it('setWatched clears then adds in order', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    await ready(t, mf);
    t.writes.length = 0;
    mf.setWatched(['(L:A)', '(L:B)', '(A:C, Bool)']);
    expect(t.written(CMD)).toEqual([
      'MF.SimVars.Clear', 'MF.SimVars.Add.(L:A)', 'MF.SimVars.Add.(L:B)', 'MF.SimVars.Add.(A:C, Bool)', 'MF.Ping',
    ]);
    expect(t.floatCounts.get(LVARS)).toBe(3);
  });

  it('float at index 1 emits value for rpns[1]', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    await ready(t, mf);
    mf.setWatched(['(L:A)', '(L:B)']);
    t.respond(RESP, 'MF.Pong'); // initial sync
    t.respond(RESP, 'MF.Pong'); // setWatched sync
    const values: [string, number][] = [];
    mf.on('value', (r, v) => values.push([r, v]));
    t.float(LVARS, 1, 42);
    expect(values).toEqual([['(L:B)', 42]]);
    t.float(LVARS, 5, 1); // beyond watched list: ignored
    expect(values).toEqual([['(L:B)', 42]]);
  });

  it('float32 noise is rounded to 7 significant digits', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    await ready(t, mf);
    mf.setWatched(['(L:A)']);
    t.respond(RESP, 'MF.Pong'); t.respond(RESP, 'MF.Pong');
    const values: number[] = [];
    mf.on('value', (_r, v) => values.push(v));
    t.float(LVARS, 0, Math.fround(0.1));
    expect(values).toEqual([0.1]);
  });

  it('after a sync completes, emits every watched value (zero if the area was never changed)', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    await ready(t, mf);
    t.respond(RESP, 'MF.Pong'); // initial (empty) sync done
    const values: [string, number][] = [];
    mf.on('value', (r, v) => values.push([r, v]));
    mf.setWatched(['(L:A)', '(L:B)']);
    t.float(LVARS, 1, 3); // written by Add while syncing: not emitted yet
    expect(values).toEqual([]);
    t.respond(RESP, 'MF.Pong');
    expect(values).toEqual([['(L:A)', 0], ['(L:B)', 3]]);
  });

  it('waits for the last of several overlapping syncs', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    await ready(t, mf);
    const values: [string, number][] = [];
    mf.on('value', (r, v) => values.push([r, v]));
    mf.setWatched(['(L:A)']);
    mf.setWatched(['(L:B)']);
    t.respond(RESP, 'MF.Pong');
    t.respond(RESP, 'MF.Pong');
    expect(values).toEqual([]);
    t.respond(RESP, 'MF.Pong');
    expect(values).toEqual([['(L:B)', 0]]);
  });

  it('execute sends Set then DummyCmd', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    expect(() => mf.execute('1 (>L:A)')).toThrow();
    await ready(t, mf);
    t.writes.length = 0;
    mf.execute('1 (>L:A)');
    expect(t.written(CMD)).toEqual(['MF.SimVars.Set.1 (>L:A)', 'MF.DummyCmd']);
  });

  it('setWatched during pending connect is applied after ready', async () => {
    const t = new FakeTransport();
    const mf = new MobiFlightClient(t);
    const p = mf.connect();
    await flush();
    mf.setWatched(['(L:A)', '(L:B)']);
    expect(t.written(CMD)).toEqual([]);
    t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
    await p;
    expect(t.written(CMD)).toEqual(['MF.SimVars.Clear', 'MF.SimVars.Add.(L:A)', 'MF.SimVars.Add.(L:B)', 'MF.Ping']);
    expect(t.floatCounts.get(LVARS)).toBe(2);
  });

  describe('sync timeout (lost Pong)', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('a LATE Pong after the timeout does not release the resync Clear zeros as real values', async () => {
      const t = new FakeTransport();
      const mf = new MobiFlightClient(t, 'RemoteCopilot', { syncTimeoutMs: 3000 });
      await ready(t, mf);
      t.respond(RESP, 'MF.Pong'); // initial (empty) sync done
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mf.setWatched(['(L:A)']);
      t.float(LVARS, 0, 7); // Add of sync #1 writes the real value
      const values: [string, number][] = [];
      mf.on('value', (r, v) => values.push([r, v]));
      vi.advanceTimersByTime(3000); // sync #1's Pong is late → resync (#2) sent
      t.respond(RESP, 'MF.Pong'); // sync #1's Pong finally arrives
      t.float(LVARS, 0, 0); // sync #2's Clear zeroes the slot
      expect(values).toEqual([]); // must NOT report 0 as a real reading
      t.float(LVARS, 0, 7); // sync #2's Add restores the real value
      t.respond(RESP, 'MF.Pong'); // sync #2 fenced
      expect(values).toEqual([['(L:A)', 7]]);
    });

    it('re-sends the sync batch when Pong does not arrive; a truly lost Pong keeps values withheld (never released early)', async () => {
      const t = new FakeTransport();
      const mf = new MobiFlightClient(t, 'RemoteCopilot', { syncTimeoutMs: 3000 });
      await ready(t, mf);
      t.respond(RESP, 'MF.Pong'); // initial (empty) sync done
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const values: [string, number][] = [];
      let stale = 0;
      mf.on('value', (r, v) => values.push([r, v]));
      mf.on('stale', () => { stale++; });
      mf.setWatched(['(L:A)']);
      t.writes.length = 0;
      vi.advanceTimersByTime(2999);
      expect(t.written(CMD)).toEqual([]);
      expect(stale).toBe(0);
      vi.advanceTimersByTime(1); // Pong lost
      expect(stale).toBe(1);
      expect(t.written(CMD)).toEqual(['MF.SimVars.Clear', 'MF.SimVars.Add.(L:A)', 'MF.Ping']);
      t.float(LVARS, 0, 5);
      expect(values).toEqual([]); // still withheld until the resync is fenced
      t.respond(RESP, 'MF.Pong'); // only one Pong for two outstanding syncs: can't tell which it fences
      t.float(LVARS, 0, 6);
      expect(values).toEqual([]); // stays unknown rather than risk a false reading
      // Recovery for a truly lost Pong is 'lost' → re-handshake (see the next test).
    });

    it('after repeated failures becomes not ready (lost) and recovers via a fresh handshake', async () => {
      const t = new FakeTransport();
      const mf = new MobiFlightClient(t, 'RemoteCopilot', { syncTimeoutMs: 3000, maxSyncRetries: 2 });
      mf.setWatched(['(L:A)']);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // before ready(): the first sync arms the timer
      await ready(t, mf);
      let lost = 0; let stale = 0;
      mf.on('lost', () => { lost++; });
      mf.on('stale', () => { stale++; });
      vi.advanceTimersByTime(3000); // retry 1
      vi.advanceTimersByTime(3000); // retry 2
      expect(lost).toBe(0);
      expect(mf.isReady).toBe(true);
      t.writes.length = 0;
      vi.advanceTimersByTime(3000); // give up
      expect(lost).toBe(1);
      expect(stale).toBe(3);
      expect(mf.isReady).toBe(false);
      expect(t.written(CMD)).toEqual([]); // no further resync once lost
      expect(() => mf.execute('1 (>L:A)')).toThrow();
      vi.advanceTimersByTime(30_000);
      expect(lost).toBe(1);
      // re-handshake
      vi.useRealTimers();
      const values: [string, number][] = [];
      mf.on('value', (r, v) => values.push([r, v]));
      const p = mf.connect();
      await flush();
      expect(t.written('MobiFlight.Command')).toEqual(['MF.DummyCmd', 'MF.Clients.Add.RemoteCopilot']);
      t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
      await p;
      expect(mf.isReady).toBe(true);
      expect(t.written(CMD)).toEqual(['MF.SimVars.Clear', 'MF.SimVars.Add.(L:A)', 'MF.Ping']);
      expect(t.stringHandlerCount(RESP)).toBe(1); // client channels are subscribed once only
      expect(t.stringHandlerCount('MobiFlight.Response')).toBe(1);
      t.float(LVARS, 0, 1);
      t.respond(RESP, 'MF.Pong');
      expect(values).toEqual([['(L:A)', 1]]);
    });
  });
});
