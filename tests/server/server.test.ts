import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildServer, type ServerDeps } from '../../src/server/server';
import { AirportLayoutError } from '../../src/server/airports/airportLayout';
import { MockSim } from '../../src/server/sim/mockSim';
import { createMappingApi, type MappingApi } from '../../src/server/mapping/mappingApi';
import { loadControlMaps, type ControlMap } from '../../src/server/config/controlMap';
import type { ChecklistDef } from '../../src/server/config/checklists';
import { SimbriefError } from '../../src/server/simbrief/simbrief';
import type { ServerMsg } from '../../src/shared/protocol';
import type { AppState, Route } from '../../src/shared/types';

const PASSWORD = 'pw-test';
const ROUTE1: Route = {
  origin: { ident: 'EGLL', lat: 51.47, lon: -0.46 },
  destination: { ident: 'KJFK', lat: 40.64, lon: -73.78 },
  fixes: [{ ident: 'A', lat: 51, lon: -1 }, { ident: 'B', lat: 50, lon: -10 }],
  fetchedAt: '2026-12-10T00:00:00.000Z',
};
const CHECKLISTS: ChecklistDef[] = [
  { id: 'before-start', title: 'Before Start', items: [
    { challenge: 'Gear', response: 'DOWN', autoCheck: { control: 'gear', equals: ['DOWN'] } },
    { challenge: 'Beacon', response: 'ON' },
  ] },
  { id: 'after-start', title: 'After Start', items: [{ challenge: 'Flaps', response: 'SET' }] },
];

class Client {
  readonly msgs: ServerMsg[] = [];
  private pos = 0;
  private listeners: (() => void)[] = [];
  closeCode: number | null = null;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      this.msgs.push(JSON.parse(d.toString()) as ServerMsg);
      for (const l of [...this.listeners]) l();
    });
    ws.on('close', (code) => {
      this.closeCode = code;
      for (const l of [...this.listeners]) l();
    });
  }

  /** Resolves with the first not-yet-consumed message matching pred (in order). */
  waitFor(pred: (m: ServerMsg) => boolean, timeoutMs = 3000): Promise<ServerMsg> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        for (let i = this.pos; i < this.msgs.length; i++) {
          if (pred(this.msgs[i]!)) {
            this.pos = i + 1;
            resolve(this.msgs[i]!);
            return true;
          }
        }
        return false;
      };
      if (check()) return;
      const listener = () => { if (check()) cleanup(); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('timed out waiting for message')); }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners = this.listeners.filter((l) => l !== listener);
      };
      this.listeners.push(listener);
    });
  }

  waitClose(timeoutMs = 3000): Promise<number> {
    return new Promise((resolve, reject) => {
      if (this.closeCode !== null) return resolve(this.closeCode);
      const timer = setTimeout(() => reject(new Error('timed out waiting for close')), timeoutMs);
      this.ws.once('close', (code) => { clearTimeout(timer); resolve(code); });
    });
  }

  send(msg: unknown): void {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
}

const upd = (pred: (p: Partial<AppState>) => boolean) => (m: ServerMsg) => m.type === 'update' && pred(m.partial);

describe('server', () => {
  let app: FastifyInstance;
  let sim: MockSim;
  let base: string;
  let cookie: string;
  let routeCalls: number;
  let routeImpl: () => Promise<Route>;
  const clients: Client[] = [];
  let webRoot: string | undefined;

  async function start(opts: { webRoot?: string; mapping?: MappingApi; maps?: ControlMap[]; airports?: ServerDeps['airports'] } = {}): Promise<void> {
    sim = new MockSim({ tickMs: 50, writeDelayMs: 100 });
    routeCalls = 0;
    routeImpl = async () => ROUTE1;
    app = await buildServer({
      config: { password: PASSWORD, sessionSecret: 'secret-0123456789abcdef', simbriefUsername: 'someone', port: 0 },
      sim,
      maps: opts.maps ?? loadControlMaps('config/aircraft'),
      mapping: opts.mapping,
      ...(opts.airports ? { airports: opts.airports } : {}),
      checklists: CHECKLISTS,
      fetchRoute: async () => { routeCalls++; return routeImpl(); },
      webRoot: opts.webRoot ?? join(tmpdir(), 'rc-does-not-exist-' + process.pid),
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    base = `127.0.0.1:${port}`;
    const res = await app.inject({
      method: 'POST', url: '/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ password: PASSWORD }).toString(),
    });
    const sc = res.headers['set-cookie'];
    const first = Array.isArray(sc) ? sc[0] : sc;
    if (!first) throw new Error('no session cookie');
    cookie = first.split(';')[0]!;
  }

  async function connect(withCookie = true, extraHeaders: Record<string, string> = {}): Promise<Client> {
    const ws = new WebSocket(`ws://${base}/ws`, { headers: { ...(withCookie ? { cookie } : {}), ...extraHeaders } });
    const c = new Client(ws);
    clients.push(c);
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    return c;
  }

  beforeEach(() => { webRoot = undefined; });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await sim?.stop();
    await app?.close();
    if (webRoot) rmSync(webRoot, { recursive: true, force: true });
  });

  it('ws without session is closed with 4401', async () => {
    await start();
    const c = await connect(false);
    expect(await c.waitClose()).toBe(4401);
    expect(c.msgs).toEqual([]);
  });

  it('ws with a foreign Origin is closed with 4403 even with a session', async () => {
    await start();
    const c = await connect(true, { origin: 'http://localhost:9999' });
    expect(await c.waitClose()).toBe(4403);
    expect(c.msgs).toEqual([]);
  });

  it('ws with an Origin matching Host is accepted', async () => {
    await start();
    const c = await connect(true, { origin: `http://${base}` });
    expect((await c.waitFor((x) => x.type === 'snapshot')).type).toBe('snapshot');
  });

  it('ws with a malformed Origin is closed with 4403', async () => {
    await start();
    const c = await connect(true, { origin: 'null' });
    expect(await c.waitClose()).toBe(4403);
  });

  it('ws without an Origin header (non-browser client) is accepted', async () => {
    await start();
    const c = await connect(true);
    expect((await c.waitFor((x) => x.type === 'snapshot')).type).toBe('snapshot');
  });

  it('new client receives snapshot', async () => {
    await start();
    const c = await connect();
    const m = await c.waitFor((x) => x.type === 'snapshot');
    if (m.type !== 'snapshot') throw new Error('unreachable');
    expect(m.state.sim).toBe('connected');
    expect(m.state.aircraft).toEqual({ title: 'Mock A380', mapId: 'mock-a380' });
    expect(m.state.controls.defs.map((d) => d.id)).toContain('gear');
    expect(m.state.controls.states.gear).toBeDefined();
    expect(m.state.controls.columns).toEqual([['Gear & Flaps'], ['Lights'], ['Cabin']]);
    expect(m.state.controls.defs.find((d) => d.id === 'gear_actual')!.attachTo).toBe('gear');
    expect(m.state.clients).toBe(1);
    expect(m.state.checklists.lists.map((l) => l.id)).toEqual(['before-start', 'after-start']);
    expect(m.state.route).toEqual({ route: ROUTE1, error: null, loading: false });
    expect(routeCalls).toBe(1);
  });

  it('broadcasts client count on connect and disconnect', async () => {
    await start();
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    const b = await connect();
    await b.waitFor((x) => x.type === 'snapshot');
    await a.waitFor(upd((p) => p.clients === 2));
    b.ws.close();
    await a.waitFor(upd((p) => p.clients === 1));
  });

  it('setControl round-trip broadcasts pending then idle to both clients', async () => {
    await start();
    const a = await connect();
    const b = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    await b.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'setControl', id: 'gear', value: 'DOWN' });
    for (const c of [a, b]) {
      await c.waitFor(upd((p) => p.controls?.states.gear?.status === 'pending' && p.controls.states.gear.target === 'DOWN'));
      await c.waitFor(upd((p) => p.controls?.states.gear?.status === 'idle' && p.controls.states.gear.value === 'DOWN'));
    }
  });

  it('command errors are returned to the sender', async () => {
    await start();
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'setControl', id: 'nope', value: 'X' });
    const m = await a.waitFor((x) => x.type === 'error');
    expect(m).toEqual({ type: 'error', message: 'Unknown control "nope"' });
  });

  it('telemetry broadcast throttled to <= 4 per second', async () => {
    await start();
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    const times: number[] = [];
    a.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      if (m.type === 'update' && m.partial.telemetry) times.push(Date.now());
    });
    await new Promise((r) => setTimeout(r, 1000));
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times.length).toBeLessThanOrEqual(4);
  });

  it('broadcasts sim disconnected', async () => {
    await start();
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    sim.disconnect();
    const m = await a.waitFor(upd((p) => p.sim === 'disconnected'));
    if (m.type !== 'update') throw new Error('unreachable');
    expect(m.partial.telemetry).toBeNull();
    await a.waitFor(upd((p) => p.aircraft !== undefined && p.aircraft.title === null && p.aircraft.mapId === null));
  });

  it('tick from one client appears on the other', async () => {
    await start();
    const a = await connect();
    const b = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    await b.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'tick', listId: 'before-start', index: 1, ticked: true });
    const m = await b.waitFor(upd((p) => p.checklists?.lists[0]?.items[1]?.ticked === true));
    if (m.type !== 'update') throw new Error('unreachable');
    expect(m.partial.checklists!.lists[0]!.items[0]!.ticked).toBe(false);
  });

  it('checklist auto-check recomputed when a control changes', async () => {
    await start();
    const a = await connect();
    const snap = await a.waitFor((x) => x.type === 'snapshot');
    if (snap.type !== 'snapshot') throw new Error('unreachable');
    expect(snap.state.checklists.lists[0]!.items[0]!.auto).toBe('mismatch');
    a.send({ type: 'setControl', id: 'gear', value: 'DOWN' });
    await a.waitFor(upd((p) => p.checklists?.lists[0]?.items[0]?.auto === 'match'));
  });

  it('reloadRoute error keeps previous route and sets error', async () => {
    await start();
    const a = await connect();
    const snap = await a.waitFor((x) => x.type === 'snapshot');
    if (snap.type !== 'snapshot') throw new Error('unreachable');
    expect(snap.state.route.route).toEqual(ROUTE1);
    routeImpl = async () => { throw new SimbriefError('boom'); };
    a.send({ type: 'reloadRoute' });
    await a.waitFor(upd((p) => p.route?.loading === true));
    const m = await a.waitFor(upd((p) => p.route?.loading === false));
    if (m.type !== 'update') throw new Error('unreachable');
    expect(m.partial.route).toEqual({ route: ROUTE1, error: 'boom', loading: false });
    expect(routeCalls).toBe(2);
  });

  it('malformed message returns error to sender only', async () => {
    await start();
    const a = await connect();
    const b = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    await b.waitFor((x) => x.type === 'snapshot');
    a.send('this is not json');
    const m = await a.waitFor((x) => x.type === 'error');
    expect(m.type).toBe('error');
    // A later broadcast reaches B; B must not have received an error before it.
    a.send({ type: 'activateChecklist', listId: 'after-start' });
    await b.waitFor(upd((p) => p.checklists?.activeId === 'after-start'));
    expect(b.msgs.some((x) => x.type === 'error')).toBe(false);
  });

  it('mapping messages report mapping not available', async () => {
    await start();
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'mapExec', rpn: '1 (>L:X)' });
    expect(await a.waitFor((x) => x.type === 'error')).toEqual({ type: 'error', message: 'Mapping not available' });
  });

  it('mapWatch values go only to requesting client', async () => {
    await start({ mapping: createMappingApi('config/aircraft') });
    const a = await connect();
    const b = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    await b.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'mapWatch', rpns: ['(L:MOCK_FLAPS)'] });
    const m = await a.waitFor((x) => x.type === 'mappingValues');
    expect(m).toEqual({ type: 'mappingValues', values: { '(L:MOCK_FLAPS)': 0 } });
    a.send({ type: 'mapExec', rpn: '3 (>L:MOCK_FLAPS)' });
    await a.waitFor((x) => x.type === 'mappingValues' && x.values['(L:MOCK_FLAPS)'] === 3);
    expect(b.msgs.some((x) => x.type === 'mappingValues')).toBe(false);
  });

  it("sim 'unknown' reaches dashboards as unknown controls and mapping watchers as null", async () => {
    await start({ mapping: createMappingApi('config/aircraft') });
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'mapWatch', rpns: ['(L:MOCK_FLAPS)'] });
    await a.waitFor((x) => x.type === 'mappingValues');
    sim.emit('unknown', ['(L:MOCK_FLAPS)']);
    expect(await a.waitFor((x) => x.type === 'mappingValues')).toEqual({ type: 'mappingValues', values: { '(L:MOCK_FLAPS)': null } });
    await a.waitFor(upd((p) => p.controls?.states.flaps?.value === null));
  });

  it('mapExec rejects non-ASCII and over-long rpns', async () => {
    await start({ mapping: createMappingApi('config/aircraft') });
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    a.send({ type: 'mapExec', rpn: '1 (>L:\u00DCn\u00EF)' }); // non-ASCII must be rejected
    expect((await a.waitFor((x) => x.type === 'error')).type).toBe('error');
    a.send({ type: 'mapExec', rpn: 'x'.repeat(1001) });
    expect((await a.waitFor((x) => x.type === 'error')).type).toBe('error');
  });

  it('mapping API requires auth and save refreshes the running controls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rc-mapsrv-'));
    try {
      cpSync('config/aircraft', dir, { recursive: true });
      const mapping = createMappingApi(dir);
      await start({ mapping, maps: mapping.maps() });
      expect((await app.inject({ method: 'GET', url: '/api/mapping/candidates' })).statusCode).toBe(401);
      const cands = await app.inject({ method: 'GET', url: '/api/mapping/candidates', headers: { cookie } });
      expect(Object.keys(cands.json())).toContain('gear');
      const a = await connect();
      await a.waitFor((x) => x.type === 'snapshot');
      const res = await app.inject({
        method: 'POST', url: '/api/mapping/save', headers: { cookie },
        payload: { mapFile: 'mock-a380.yaml', control: { id: 'beacon', read: '(L:MOCK_BEACON)', verified: true, notes: 'ok',
          positions: [{ value: 'OFF', label: 'OFF', raw: 0, set: '0 (>L:MOCK_BEACON)' }, { value: 'ON', label: 'ON', raw: 1, set: '1 (>L:MOCK_BEACON)' }] } },
      });
      expect(res.statusCode).toBe(200);
      await a.waitFor(upd((p) => !!p.controls?.defs.find((d) => d.id === 'beacon' && d.verified)));
      const bad = await app.inject({
        method: 'POST', url: '/api/mapping/save', headers: { cookie },
        payload: { mapFile: '../x.yaml', control: { id: 'beacon', verified: true, positions: [] } },
      });
      expect(bad.statusCode).toBe(400);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('GET /api/mapping/control/:id is auth-gated and returns the entry from the current aircraft map', async () => {
    await start({ mapping: createMappingApi('config/aircraft') });
    const a = await connect();
    await a.waitFor((x) => x.type === 'snapshot');
    expect((await app.inject({ method: 'GET', url: '/api/mapping/control/gear' })).statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url: '/api/mapping/control/gear', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mapFile: 'mock-a380.yaml', control: { id: 'gear', read: '(L:MOCK_GEAR)' } });
    const missing = await app.inject({ method: 'GET', url: '/api/mapping/control/nope', headers: { cookie } });
    expect(missing.statusCode).toBe(404);
  });

  it('serves webRoot with SPA fallback behind auth', async () => {
    webRoot = mkdtempSync(join(tmpdir(), 'rc-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>RC</title>');
    writeFileSync(join(webRoot, 'app.js'), 'console.log(1)');
    await start({ webRoot });
    const unauth = await app.inject({ method: 'GET', url: '/' });
    expect(unauth.statusCode).toBe(302);
    const root = await app.inject({ method: 'GET', url: '/', headers: { cookie } });
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('<title>RC</title>');
    const js = await app.inject({ method: 'GET', url: '/app.js', headers: { cookie } });
    expect(js.body).toBe('console.log(1)');
    const deep = await app.inject({ method: 'GET', url: '/mapping', headers: { cookie } });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('<title>RC</title>');
    const api = await app.inject({ method: 'GET', url: '/api/nothing', headers: { cookie } });
    expect(api.statusCode).toBe(404);
  });

  describe('PM features', () => {
    it('snapshot has no debrief before the first flight; finishing a checklist is announced once', async () => {
      await start();
      const c = await connect();
      const snap = await c.waitFor((x) => x.type === 'snapshot');
      if (snap.type !== 'snapshot') throw new Error('unreachable');
      expect(snap.state.debrief).toBeNull();
      c.ws.send(JSON.stringify({ type: 'tick', listId: 'before-start', index: 0, ticked: true }));
      c.ws.send(JSON.stringify({ type: 'tick', listId: 'before-start', index: 1, ticked: true }));
      const m = await c.waitFor((x) => x.type === 'update' && !!x.partial.cues?.length);
      if (m.type !== 'update') throw new Error('unreachable');
      expect(m.partial.cues![0]).toMatchObject({ kind: 'ok', text: 'Before Start checklist complete' });
      c.ws.send(JSON.stringify({ type: 'tick', listId: 'before-start', index: 1, ticked: false }));
      c.ws.send(JSON.stringify({ type: 'tick', listId: 'before-start', index: 1, ticked: true }));
      const again = await c.waitFor((x) => x.type === 'update' && (x.partial.cues?.length ?? 0) > 1);
      if (again.type !== 'update') throw new Error('unreachable');
      expect(again.partial.cues!.filter(q => q.text === 'Before Start checklist complete')).toHaveLength(2);
    });

    const send = (c: Client, m: unknown) => c.ws.send(JSON.stringify(m));
    const upd = (key: keyof AppState) => (m: ServerMsg) => m.type === 'update' && key in m.partial;

    it('snapshot carries briefing, cues, readouts, radio and aircraft limits', async () => {
      await start();
      const c = await connect();
      const m = await c.waitFor((x) => x.type === 'snapshot');
      if (m.type !== 'snapshot') throw new Error('unreachable');
      expect(m.state.briefing?.v1).toBeNull();
      expect(m.state.cues).toEqual([]);
      expect(m.state.readouts?.defs.map(d => d.id)).toContain('fcu_alt');
      expect(m.state.radio).toMatchObject({ available: true, comActive: 118.7 });
      expect(m.state.controls.limits?.vfe.FULL).toBe(182);
    });

    it('briefing edits broadcast to everyone; out-of-range values are refused', async () => {
      await start();
      const a = await connect(), b = await connect();
      await a.waitFor((x) => x.type === 'snapshot'); await b.waitFor((x) => x.type === 'snapshot');
      send(a, { type: 'setBriefing', field: 'v1', value: 142.4 });
      const m = await b.waitFor(upd('briefing'));
      if (m.type !== 'update') throw new Error('unreachable');
      expect(m.partial.briefing?.v1).toBe(142);
      send(a, { type: 'setBriefing', field: 'vapp', value: 20 });
      expect(await a.waitFor((x) => x.type === 'error')).toMatchObject({ message: 'vapp must be between 90 and 220' });
    });

    it('prefills empty briefing fields from the flight plan', async () => {
      await start();
      routeImpl = async () => ({ ...ROUTE1, plan: { transAltFt: 6000, transLevelFt: 7000, vspeeds: { v1: 140, vr: 145, v2: 150, flaps: null } } as never });
      const c = await connect();
      await c.waitFor((x) => x.type === 'snapshot');
      send(c, { type: 'setBriefing', field: 'v1', value: 133 });
      await c.waitFor(upd('briefing'));
      send(c, { type: 'reloadRoute' });
      const m = await c.waitFor((x) => x.type === 'update' && x.partial.briefing?.transAltFt === 6000);
      if (m.type !== 'update') throw new Error('unreachable');
      expect(m.partial.briefing).toMatchObject({ v1: 133, vr: 145, v2: 150, transLevelFt: 7000 });
    });

    it('serves airport layouts to logged-in dashboards only', async () => {
      const layout = { icao: 'EGLL', runways: [], taxiways: [{ ref: 'A', line: [[51, 0], [51, 0.1]] }], aprons: [], stands: [] };
      await start({ airports: { get: async (icao: string) => {
        if (icao === 'EGLL') return layout as never;
        throw new AirportLayoutError(`No airport layout in OpenStreetMap for ${icao}`);
      } } });
      expect((await app.inject({ method: 'GET', url: '/api/airport/EGLL' })).statusCode).toBe(401);
      const ok = await app.inject({ method: 'GET', url: '/api/airport/EGLL', headers: { cookie } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual(layout);
      const missing = await app.inject({ method: 'GET', url: '/api/airport/ZZZZ', headers: { cookie } });
      expect(missing.statusCode).toBe(502);
      expect(missing.json()).toEqual({ error: 'No airport layout in OpenStreetMap for ZZZZ' });
    });

    it('PA announcements become cues on every dashboard', async () => {
      await start();
      const a = await connect(), b = await connect();
      await a.waitFor((x) => x.type === 'snapshot'); await b.waitFor((x) => x.type === 'snapshot');
      send(a, { type: 'pa', id: 'prepare-landing' });
      const m = await b.waitFor(upd('cues'));
      if (m.type !== 'update') throw new Error('unreachable');
      expect(m.partial.cues?.[0]).toMatchObject({ kind: 'pa', pa: 'prepare-landing:double', speech: 'Cabin crew, prepare for landing.', seq: 1 });
      expect(m.partial.cues).toHaveLength(1);
      send(a, { type: 'pa', id: 'nope' });
      expect(await a.waitFor((x) => x.type === 'error')).toMatchObject({ message: 'Unknown announcement "nope"' });
    });

    it('radio commands reach the sim and the readback is broadcast', async () => {
      await start();
      const c = await connect();
      await c.waitFor((x) => x.type === 'snapshot');
      send(c, { type: 'radio', action: 'setStandby', value: '119.725' });
      await c.waitFor((x) => x.type === 'update' && x.partial.radio?.comStandby === 119.725);
      send(c, { type: 'radio', action: 'swap' });
      await c.waitFor((x) => x.type === 'update' && x.partial.radio?.comActive === 119.725);
      send(c, { type: 'radio', action: 'setStandby', value: '99' });
      expect(await c.waitFor((x) => x.type === 'error')).toMatchObject({ message: 'Frequency must be 118.000-136.990' });
    });
  });
});
