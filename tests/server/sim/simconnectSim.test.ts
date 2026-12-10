import { describe, it, expect, vi, afterEach } from 'vitest';
import { SimConnectSim } from '../../../src/server/sim/simconnectSim';
import type { ClientDataTransport } from '../../../src/server/sim/mobiflight';
import { FakeTransport } from './fakeTransport';

const flush = () => new Promise<void>(r => setImmediate(r));
const RESP = 'RemoteCopilot.Response';
const LVARS = 'RemoteCopilot.LVars';

/** Drives SimConnectSim's MobiFlight wiring without a real SimConnect socket. */
interface Internals {
  connected: boolean;
  gen: number;
  startMobiFlight(t: ClientDataTransport, gen: number, opts?: { syncTimeoutMs?: number; maxSyncRetries?: number }): void;
  teardown(): void;
}

describe('SimConnectSim MobiFlight sync loss', () => {
  let sim: SimConnectSim | null = null;
  afterEach(() => {
    if (sim) (sim as unknown as Internals).teardown();
    sim = null;
    vi.useRealTimers();
  });

  it("emits 'unknown' for known values when a sync Pong is late, then values again once both Pongs arrive", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    sim = new SimConnectSim();
    const s = sim as unknown as Internals;
    const t = new FakeTransport();
    s.connected = true;
    s.gen = 1;
    const values: [string, number][] = [];
    const unknown: string[][] = [];
    sim.on('value', (r, v) => values.push([r, v]));
    sim.on('unknown', (r) => unknown.push(r));
    sim.watch('controls', ['(L:A)', '(L:B)']);
    s.startMobiFlight(t, 1, { syncTimeoutMs: 3000 });
    await flush();
    t.respond('MobiFlight.Response', 'MF.Clients.Add.RemoteCopilot.Finished');
    await flush();
    t.float(LVARS, 0, 1);
    t.respond(RESP, 'MF.Pong');
    expect(values).toEqual([['(L:A)', 1], ['(L:B)', 0]]);
    sim.watch('controls', ['(L:A)']); // resync; its Pong is lost
    vi.advanceTimersByTime(3000);
    expect(unknown).toEqual([['(L:A)']]);
    // Re-watching by a new owner must not replay the now-unknown value.
    values.length = 0;
    sim.watch('mapping:1', ['(L:A)']);
    expect(values).toEqual([]);
    t.respond(RESP, 'MF.Pong'); // the late original Pong: settles only its own sync
    expect(values).toEqual([]);
    t.respond(RESP, 'MF.Pong'); // resync answered
    expect(values).toEqual([['(L:A)', 1]]);
  });
});
