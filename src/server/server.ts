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
import { createAuth } from './auth/auth';
import { parseClientMsg, type ClientMsg, type ServerMsg } from '../shared/protocol';
import type { AppState, Route, RouteState, SimStatus, Telemetry } from '../shared/types';

export interface ServerDeps {
  config: AppConfig;
  sim: SimSource;
  maps: ControlMap[];
  checklists: ChecklistDef[];
  fetchRoute: (u: string | null) => Promise<Route>;
  webRoot?: string;
  /** Task 14: MappingApi. Unused until then; mapWatch/mapExec reply "Mapping not available". */
  mapping?: unknown;
  /** Called whenever a route is successfully (re)fetched — main.ts feeds it to MockSim. */
  onRouteChange?: (route: Route | null) => void;
}

const TELEMETRY_INTERVAL_MS = 250;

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

  const controls = new ControlEngine(sim, deps.maps);
  const checklists = new ChecklistEngine(deps.checklists, {
    control: (id) => controls.valueOf(id),
    telemetry: () => telemetry,
  });
  let checklistsJson = JSON.stringify(checklists.view());

  // Engine objects are live and mutated in place (R9): every message is serialised
  // synchronously in send/broadcast, so no stale/shared references escape.
  const controlsPartial = () => ({ defs: controls.defs(), states: controls.states() });
  const aircraftPartial = () => ({ title: aircraftTitle, mapId: controls.mapId() });

  function snapshot(): AppState {
    return {
      sim: simStatus,
      aircraft: aircraftPartial(),
      telemetry,
      controls: controlsPartial(),
      checklists: checklists.view(),
      route: routeState,
      clients: sockets.size,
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
  }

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
    }
    broadcast(s === 'disconnected' ? { sim: s, telemetry: null } : { sim: s });
    if (s === 'disconnected') refreshChecklists();
  };
  const onAircraft = (title: string | null) => {
    aircraftTitle = title;
    // The engine already emitted 'changed' synchronously; send controls with the aircraft instead.
    controlsDirty = false;
    broadcast({ aircraft: aircraftPartial(), controls: controlsPartial() });
    refreshChecklists();
  };
  const onTelemetry = (t: Telemetry) => {
    telemetry = t;
    telemetryDirty = true;
    if (telemetryTimer === null) flushTelemetry();
    refreshChecklists();
  };
  sim.on('status', onStatus);
  sim.on('aircraft', onAircraft);
  sim.on('telemetry', onTelemetry);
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
      deps.onRouteChange?.(route);
    } catch (e) {
      if (seq !== routeSeq) return;
      routeState = { ...routeState, error: e instanceof Error ? e.message : String(e), loading: false };
    }
    broadcast({ route: routeState });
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
      case 'mapWatch':
      case 'mapExec':
        r = { ok: false, error: 'Mapping not available' };
        break;
    }
    if (!r.ok) send(ws, { type: 'error', message: r.error });
  }

  // ---- plugins & routes ----
  await app.register(fastifyWebsocket);
  app.get('/ws', { websocket: true }, (ws, req) => {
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
      if (!sockets.delete(ws)) return;
      broadcast({ clients: sockets.size });
    });
    send(ws, { type: 'snapshot', state: snapshot() });
    broadcast({ clients: sockets.size }, ws);
  });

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
    controls.off('changed', onControlsChanged);
    checklists.off('changed', refreshChecklists);
    routeSeq++; // discard any in-flight route fetch result
    for (const ws of sockets) ws.terminate();
    sockets.clear();
  });

  void loadRoute();
  sim.start();
  return app;
}
