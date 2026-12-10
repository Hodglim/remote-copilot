import { describe, it, expect } from 'vitest';
import { MobiFlightClient, type ClientDataTransport } from '../../../src/server/sim/mobiflight';

class FakeTransport implements ClientDataTransport {
  private readonly ids = new Map<string, number>();
  private readonly names = new Map<number, string>();
  readonly sizes = new Map<string, number>();
  readonly writes: { area: string; s: string }[] = [];
  readonly floatCounts = new Map<string, number>();
  private readonly stringCbs = new Map<number, ((s: string) => void)[]>();
  private readonly floatCbs = new Map<number, ((i: number, v: number) => void)[]>();

  createArea(name: string, size: number): Promise<number> {
    let id = this.ids.get(name);
    if (id === undefined) {
      id = this.ids.size + 10;
      this.ids.set(name, id); this.names.set(id, name); this.sizes.set(name, size);
    }
    return Promise.resolve(id);
  }
  writeString(areaId: number, s: string): void { this.writes.push({ area: this.names.get(areaId)!, s }); }
  onString(areaId: number, cb: (s: string) => void): void {
    this.stringCbs.set(areaId, [...(this.stringCbs.get(areaId) ?? []), cb]);
  }
  defineFloats(areaId: number, count: number): void { this.floatCounts.set(this.names.get(areaId)!, count); }
  onFloat(areaId: number, cb: (index: number, value: number) => void): void {
    this.floatCbs.set(areaId, [...(this.floatCbs.get(areaId) ?? []), cb]);
  }

  // test helpers
  written(area: string): string[] { return this.writes.filter(w => w.area === area).map(w => w.s); }
  respond(area: string, s: string): void {
    const id = this.ids.get(area);
    if (id !== undefined) for (const cb of this.stringCbs.get(id) ?? []) cb(s);
  }
  float(area: string, i: number, v: number): void {
    const id = this.ids.get(area);
    if (id !== undefined) for (const cb of this.floatCbs.get(id) ?? []) cb(i, v);
  }
}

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
});
