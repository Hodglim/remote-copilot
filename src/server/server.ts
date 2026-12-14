import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket, { type WebSocket } from '@fastify/websocket';
import type { AppConfig } from './config/appConfig';
import type { ControlMap } from './config/controlMap';
import type { ChecklistDef } from './config/checklists';
import type { SimSource } from './sim/simSource';
import { ControlEngine } from './controls/controlEngine';
import { ChecklistEngine } from './checklists/checklistEngine';
import { ReadoutEngine } from './readouts/readoutEngine';
import { CueEngine, type CueOut } from './monitoring/cueEngine';
import { ChecklistPrompter } from './monitoring/checklistPrompter';
import { FlightRecorder } from './monitoring/flightRecorder';
import { PA_ANNOUNCEMENTS } from '../shared/calls';
import type { MappingApi, SaveRequest } from './mapping/mappingApi';
import { createAuth } from './auth/auth';
import { parseClientMsg, type ClientMsg, type ServerMsg } from '../shared/protocol';
import { INVALID_RPN_MESSAGE, validRpn } from '../shared/rpn';
import { BRIEFING_FIELDS, type AirportLayout, type AppState, type Briefing, type BriefingField, type Cue, type Result, type Route, type RouteState, type SimStatus, type Telemetry } from '../shared/types';

export interface ServerDeps {
  config: AppConfig;
  sim: SimSource;
  maps: ControlMap[];
  checklists: ChecklistDef[];
  fetchRoute: (u: string | null) => Promise<Route>;
  webRoot?: string;
  /** Hidden mapping page backend. When absent, mapWatch/mapExec reply "Mapping not available". */
  mapping?: MappingApi;
  /** Airport ground layouts (OpenStreetMap) for the taxi diagram on the map. */
  airports?: { get(icao: string): Promise<AirportLayout> };
  /** Called whenever a route is successfully (re)fetched — main.ts feeds it to MockSim. */
  onRouteChange?: (route: Route | null) => void;
}

const TELEMETRY_INTERVAL_MS = 250;
const CUE_HISTORY = 12;

/** Allowed briefing ranges; null always clears a field. */
const BRIEFING_RANGE: Record<BriefingField, [number, number]> = {
  v1: [60, 250], vr: [60, 250], v2: [60, 260], vapp: [90, 220], f: [100, 300], s: [120, 330], gd: [150, 330],
  minimumsFt: [-1500, 15_000], transAltFt: [1000, 20_000], transLevelFt: [1000, 25_000],
};
export function emptyBriefing(): Briefing {
  return Object.fromEntries(BRIEFING_FIELDS.map(f => [f, null])) as Briefing;
}
/** Fills only empty briefing fields from the flight plan, so a re-fetched plan never overwrites what a pilot typed. */
export function prefillBriefing(b: Briefing, route: Route | null): Briefing {
  const p = route?.plan;
  if (!p) return b;
  const from: Partial<Briefing> = {
    transAltFt: p.transAltFt, transLevelFt: p.transLevelFt,
    v1: p.vspeeds?.v1 ?? null, vr: p.vspeeds?.vr ?? null, v2: p.vspeeds?.v2 ?? null,
  };
  const next = { ...b };
  for (const [k, v] of Object.entries(from) as [BriefingField, number | null][]) if (next[k] === null && v !== null) next[k] = v;
  return next;
}

/** Wires auth, sim, engines, SimBrief and static hosting together, plus the `/ws` hub. Starts the sim. */
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { config, sim } = deps;
  const app = Fastify({ logger: false });

  // R11/R12: auth first (it registers @fastify/cookie and the session gate).
  const auth = createAuth({ password: config.password, secret: config.sessionSecret });
  auth.register(app);

  // ---- shared state ----
  let simStatus: SimStatus = 'disconnected';
  let aircraftTitle: string | null = null;
  let telemetry: Telemetry | null = null;
  let routeState: RouteState = { route: null, error: null, loading: false };
  let routeSeq = 0;
  const sockets = new Set<WebSocket>();
  // Mapping page: per-socket owner id and watched rpns.
  const mapClients = new Map<WebSocket, { owner: string; rpns: Set<string> }>();
  let nextClientId = 1;

  const controls = new ControlEngine(sim, deps.maps);
  const readouts = new ReadoutEngine(sim, deps.maps);
  const cueEngine = new CueEngine();
  let briefing: Briefing = emptyBriefing();
  let cues: Cue[] = [];
  let cueSeq = 0;
  const checklists = new ChecklistEngine(deps.checklists, {
    control: (id) => controls.valueOf(id),
    telemetry: () => telemetry,
  });
  let checklistsJson = JSON.stringify(checklists.view());
  /** Which lists were complete at the last refresh, to announce "X checklist complete" once. */
  let completeIds = new Set(checklists.view().lists.filter(l => l.complete).map(l => l.id));
  const prompter = new ChecklistPrompter();
  const recorder = new FlightRecorder(() => ({
    origin: routeState.route?.origin.ident ?? null,
    destination: routeState.route?.destination.ident ?? null,
    plan: routeState.route?.plan,
  }));

  // Engine objects are live and mutated in place (R9): every message is serialised
  // synchronously in send/broadcast, so no stale/shared references escape.
  const controlsPartial = () => {
    const columns = controls.columns();
    const limits = controls.limits();
    return { defs: controls.defs(), states: controls.states(), ...(columns ? { columns } : {}), ...(limits ? { limits } : {}) };
  };
  const aircraftPartial = () => ({ title: aircraftTitle, mapId: controls.mapId() });

  function snapshot(): AppState {
    return {
      sim: simStatus,
      aircraft: aircraftPartial(),
      telemetry,
      controls: controlsPartial(),
      checklists: checklists.view(),
      debrief: recorder.current(),
      route: routeState,
      clients: sockets.size,
      briefing,
      cues,
      readouts: readouts.view(),
      radio: readouts.radio(),
    };
  }

  function sendRaw(ws: WebSocket, data: string): void {
    if (ws.readyState !== ws.OPEN) return;
    try {
      ws.send(data);
    } catch {
      /* one bad socket must not break the others */
    }
  }
  const send = (ws: WebSocket, msg: ServerMsg) => sendRaw(ws, JSON.stringify(msg));
  function broadcast(partial: Partial<AppState>, except?: WebSocket): void {
    const data = JSON.stringify({ type: 'update', partial } satisfies ServerMsg);
    for (const ws of sockets) if (ws !== except) sendRaw(ws, data);
  }

  /** Recomputes the checklist view; broadcasts only if its JSON changed. */
  function refreshChecklists(): void {
    const view = checklists.view();
    const json = JSON.stringify(view);
    if (json === checklistsJson) return;
    checklistsJson = json;
    broadcast({ checklists: view });
    const nowComplete = new Set(view.lists.filter(l => l.complete).map(l => l.id));
    const finished = view.lists.filter(l => l.complete && !completeIds.has(l.id));
    completeIds = nowComplete;
    pushCues(finished.map(l => ({ kind: 'ok', text: `${l.title} checklist complete` })));
  }

  // ---- cues ----
  function pushCues(list: (CueOut & { pa?: string; speech?: string })[]): void {
    if (list.length === 0) return;
    const now = Date.now();
    const added: Cue[] = list.map(c => ({ seq: ++cueSeq, at: now, ...c }));
    cues = [...added.reverse(), ...cues].slice(0, CUE_HISTORY);
    broadcast({ cues });
  }

  // ---- readouts/radio: coalesce like controls ----
  let readoutsDirty = false;
  function onReadoutsChanged(): void {
    if (readoutsDirty) return;
    readoutsDirty = true;
    queueMicrotask(() => {
      readoutsDirty = false;
      broadcast({ readouts: readouts.view(), radio: readouts.radio() });
    });
  }
  readouts.on('changed', onReadoutsChanged);

  // ---- controls: coalesce bursts of 'changed' within one tick ----
  let controlsDirty = false;
  function onControlsChanged(): void {
    if (controlsDirty) return;
    controlsDirty = true;
    queueMicrotask(flushControls);
  }
  function flushControls(): void {
    if (!controlsDirty) return;
    controlsDirty = false;
    broadcast({ controls: controlsPartial() });
    refreshChecklists();
  }

  // ---- telemetry: keep latest, broadcast at most every 250 ms ----
  let telemetryDirty = false;
  let telemetryTimer: ReturnType<typeof setTimeout> | null = null;
  function flushTelemetry(): void {
    if (!telemetryDirty) {
      telemetryTimer = null;
      return;
    }
    telemetryDirty = false;
    broadcast({ telemetry });
    telemetryTimer = setTimeout(flushTelemetry, TELEMETRY_INTERVAL_MS);
  }

  // ---- sim listeners (ControlEngine subscribed first, so its state is current here) ----
  const onStatus = (s: SimStatus) => {
    simStatus = s;
    if (s === 'disconnected') {
      telemetry = null;
      telemetryDirty = false;
      resetFlightMonitors();
    }
    broadcast(s === 'disconnected' ? { sim: s, telemetry: null } : { sim: s });
    if (s === 'disconnected') refreshChecklists();
  };
  const onAircraft = (title: string | null) => {
    aircraftTitle = title;
    resetFlightMonitors();
    // The engine already emitted 'changed' synchronously; send controls with the aircraft instead.
    controlsDirty = false;
    broadcast({ aircraft: aircraftPartial(), controls: controlsPartial() });
    refreshChecklists();
  };
  function resetFlightMonitors(): void {
    cueEngine.reset();
    prompter.reset();
    const before = recorder.current();
    recorder.reset();
    if (recorder.current() !== before) broadcast({ debrief: recorder.current() });
  }
  const onTelemetry = (t: Telemetry) => {
    telemetry = t;
    const now = Date.now();
    const control = (id: string) => controls.valueOf(id);
    const fired = cueEngine.update({ t, briefing, control, selectedAltFt: readouts.value('fcu_alt') });
    let debriefChanged = false;
    for (const c of fired) debriefChanged = recorder.noteCue(c) || debriefChanged;
    pushCues(fired);

    // Checklist prompts: select the list on every dashboard and say so in the callout bar.
    const lists = checklists.view().lists;
    const prompts = prompter.update({
      t, nowMs: now, control, briefing,
      isComplete: (id) => lists.find(l => l.id === id)?.complete ?? null,
    });
    for (const p of prompts) {
      checklists.activate(p.listId);
      const title = lists.find(l => l.id === p.listId)!.title;
      pushCues([{ kind: 'action', text: `${title} checklist`, detail: p.detail }]);
    }

    const wasComplete = recorder.current()?.status === 'complete';
    debriefChanged = recorder.update({ t, nowMs: now, control, limits: controls.limits() }) || debriefChanged;
    const d = recorder.current();
    const justCompleted = d?.status === 'complete' && !wasComplete;
    if (justCompleted) recorder.setChecklists(checklists.view().lists.map(l => ({ id: l.id, title: l.title, complete: l.complete })));
    if (debriefChanged || justCompleted) broadcast({ debrief: d });
    if (justCompleted) {
      const td = d!.touchdown;
      pushCues([{ kind: 'ok', text: 'Flight complete - debrief ready',
        ...(td ? { detail: `Touchdown ${td.vsFpm} fpm${td.g !== null ? `, ${td.g.toFixed(2)} G` : ''}` } : {}) }]);
    }
    telemetryDirty = true;
    if (telemetryTimer === null) flushTelemetry();
    refreshChecklists();
  };
  sim.on('status', onStatus);
  sim.on('aircraft', onAircraft);
  sim.on('telemetry', onTelemetry);
  const onMapValue = (rpn: string, value: number) => {
    for (const [ws, c] of mapClients) if (c.rpns.has(rpn)) send(ws, { type: 'mappingValues', values: { [rpn]: value } });
  };
  sim.on('value', onMapValue);
  const onMapUnknown = (rpns: string[]) => {
    for (const [ws, c] of mapClients) {
      const values: Record<string, null> = {};
      for (const r of rpns) if (c.rpns.has(r)) values[r] = null;
      if (Object.keys(values).length > 0) send(ws, { type: 'mappingValues', values });
    }
  };
  sim.on('unknown', onMapUnknown);
  controls.on('changed', onControlsChanged);
  checklists.on('changed', refreshChecklists);

  // ---- route ----
  async function loadRoute(): Promise<void> {
    const seq = ++routeSeq;
    routeState = { ...routeState, loading: true };
    broadcast({ route: routeState });
    try {
      const route = await deps.fetchRoute(config.simbriefUsername);
      if (seq !== routeSeq) return;
      routeState = { route, error: null, loading: false };
      const filled = prefillBriefing(briefing, route);
      if (JSON.stringify(filled) !== JSON.stringify(briefing)) {
        briefing = filled;
        broadcast({ briefing });
      }
      deps.onRouteChange?.(route);
      // Warm the airport-layout cache: the first OpenStreetMap fetch for a big airport can take 30 s+.
      for (const icao of [route.origin.ident, route.destination.ident]) deps.airports?.get(icao).catch(() => { /* shown when the map asks */ });
    } catch (e) {
      if (seq !== routeSeq) return;
      routeState = { ...routeState, error: e instanceof Error ? e.message : String(e), loading: false };
    }
    broadcast({ route: routeState });
  }

  // ---- mapping page ----
  function mapWatch(ws: WebSocket, rpns: string[]): Result {
    if (!deps.mapping) return { ok: false, error: 'Mapping not available' };
    if (rpns.length > 100 || !rpns.every(validRpn)) return { ok: false, error: INVALID_RPN_MESSAGE };
    let c = mapClients.get(ws);
    if (!c) {
      c = { owner: `mapping:${nextClientId++}`, rpns: new Set() };
      mapClients.set(ws, c);
    }
    c.rpns = new Set(rpns);
    sim.watch(c.owner, [...c.rpns]);
    return { ok: true };
  }
  function mapExec(ws: WebSocket, rpn: string): Result {
    if (!deps.mapping) return { ok: false, error: 'Mapping not available' };
    if (!validRpn(rpn)) return { ok: false, error: INVALID_RPN_MESSAGE };
    sim.execute(rpn).catch((e: unknown) => send(ws, { type: 'error', message: e instanceof Error ? e.message : String(e) }));
    return { ok: true };
  }

  function setBriefing(field: BriefingField, value: number | null): Result {
    if (value !== null) {
      const [lo, hi] = BRIEFING_RANGE[field];
      if (value < lo || value > hi) return { ok: false, error: `${field} must be between ${lo} and ${hi}` };
      value = Math.round(value);
    }
    if (briefing[field] === value) return { ok: true };
    briefing = { ...briefing, [field]: value };
    broadcast({ briefing });
    return { ok: true };
  }

  /**
   * Cross-site WebSocket hijacking guard: browsers always send Origin on a WS handshake, and the
   * session cookie alone does not prove the page is ours (same-site pages on another localhost port,
   * weak SameSite). If Origin is present its host must equal the Host header. Absent Origin (non-browser
   * clients) is allowed — they still need the session cookie. The Vite dev proxy keeps Host (no
   * changeOrigin) and cloudflared forwards the original Host, so both match.
   */
  function originAllowed(origin: string | undefined, host: string | undefined): boolean {
    if (origin === undefined) return true;
    try {
      return !!host && new URL(origin).host === host.toLowerCase();
    } catch {
      return false;
    }
  }

  // ---- client messages ----
  function handle(ws: WebSocket, msg: ClientMsg): void {
    let r: { ok: true } | { ok: false; error: string } = { ok: true };
    switch (msg.type) {
      case 'setControl': r = controls.command(msg.id, msg.value); break;
      case 'tick': r = checklists.tick(msg.listId, msg.index, msg.ticked); break;
      case 'activateChecklist': r = checklists.activate(msg.listId); break;
      case 'resetChecklists': checklists.reset(); break;
      case 'reloadRoute': void loadRoute(); break;
      case 'mapWatch': r = mapWatch(ws, msg.rpns); break;
      case 'mapExec': r = mapExec(ws, msg.rpn); break;
      case 'setBriefing': r = setBriefing(msg.field, msg.value); break;
      case 'pa': {
        const a = PA_ANNOUNCEMENTS.find(x => x.id === msg.id);
        if (!a) { r = { ok: false, error: `Unknown announcement "${msg.id}"` }; break; }
        const route = routeState.route;
        const speech = a.speech({
          callsign: route?.plan?.callsign ?? null, origin: route?.origin.ident ?? null, destination: route?.destination.ident ?? null,
        });
        pushCues([{ kind: 'pa', text: `PA: ${a.label}`, pa: `${a.id}:${a.chime}`, speech }]);
        break;
      }
      case 'radio': r = readouts.radioCommand(msg); break;
    }
    if (!r.ok) send(ws, { type: 'error', message: r.error });
  }

  // ---- plugins & routes ----
  await app.register(fastifyWebsocket);
  app.get('/ws', { websocket: true }, (ws, req) => {
    if (!originAllowed(req.headers.origin, req.headers.host)) {
      ws.close(4403, 'Forbidden origin');
      return;
    }
    // '/ws' passes the HTTP session gate deliberately (R12): check here, close before sending anything.
    if (!auth.isAuthed(req)) {
      ws.close(4401, 'Unauthorized');
      return;
    }
    sockets.add(ws);
    ws.on('error', () => { /* handled by close */ });
    ws.on('message', (data, isBinary) => {
      const msg = isBinary ? null : parseClientMsg(data.toString());
      if (!msg) {
        send(ws, { type: 'error', message: 'Invalid message' });
        return;
      }
      handle(ws, msg);
    });
    ws.on('close', () => {
      const mc = mapClients.get(ws);
      if (mc) {
        mapClients.delete(ws);
        sim.watch(mc.owner, []);
      }
      if (!sockets.delete(ws)) return;
      broadcast({ clients: sockets.size });
    });
    send(ws, { type: 'snapshot', state: snapshot() });
    broadcast({ clients: sockets.size }, ws);
  });

  if (deps.airports) {
    const airports = deps.airports;
    app.get<{ Params: { icao: string } }>('/api/airport/:icao', async (req, reply) => {
      try {
        return await airports.get(req.params.icao);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply.code(msg.startsWith('Invalid') ? 400 : 502).send({ error: msg });
      }
    });
  }

  if (deps.mapping) {
    const mapping = deps.mapping;
    app.get('/api/mapping/candidates', async () => mapping.candidates());
    app.get<{ Params: { id: string } }>('/api/mapping/control/:id', async (req, reply) => {
      const entry = mapping.entry(req.params.id, controls.mapId());
      if (!entry) return reply.code(404).send({ ok: false, error: `No map entry for control "${req.params.id}"` });
      return entry;
    });
    app.post('/api/mapping/save', async (req, reply) => {
      const r = mapping.save(req.body as SaveRequest);
      if (!r.ok) return reply.code(400).send(r);
      try {
        const maps = mapping.maps();
        controls.setMaps(maps); // engine emits 'changed' -> controls broadcast
        readouts.setMaps(maps);
      } catch (e) {
        return reply.code(500).send({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return r;
    });
  }

  const webRoot = resolve(deps.webRoot ?? 'dist/web');
  if (existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      const isApi = path === '/api' || path.startsWith('/api/');
      const isWs = path === '/ws' || path.startsWith('/ws/');
      if (req.method === 'GET' && !isApi && !isWs) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not found' });
    });
  } else {
    console.warn(`Web root ${webRoot} not found; static UI not served (run "npm run build:web").`);
  }

  app.addHook('onClose', async () => {
    if (telemetryTimer) clearTimeout(telemetryTimer);
    telemetryTimer = null;
    sim.off('status', onStatus);
    sim.off('aircraft', onAircraft);
    sim.off('telemetry', onTelemetry);
    sim.off('value', onMapValue);
    sim.off('unknown', onMapUnknown);
    controls.off('changed', onControlsChanged);
    readouts.off('changed', onReadoutsChanged);
    checklists.off('changed', refreshChecklists);
    routeSeq++; // discard any in-flight route fetch result
    for (const ws of sockets) ws.terminate();
    sockets.clear();
    mapClients.clear();
  });

  void loadRoute();
  sim.start();
  return app;
}
