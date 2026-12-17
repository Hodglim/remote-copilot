import { EventEmitter } from 'node:events';
import {
  ClientDataPeriod,
  ClientDataRequestFlag,
  Protocol,
  SimConnectConnection,
  SimConnectConstants,
  SimConnectDataType,
  SimConnectPeriod,
  type RecvEvent,
  type RecvException,
  type RecvSimObjectData,
} from 'node-simconnect';
import type { Telemetry } from '../../shared/types';
import { MF_MESSAGE_SIZE, MobiFlightClient, type ClientDataTransport, type MobiFlightOptions } from './mobiflight';
import type { SimEvents, SimSource } from './simSource';

const APP_NAME = 'RemoteCopilot';
const OPEN_TIMEOUT_MS = 10_000;
const MF_TIMEOUT_MS = 5_000;

// SimConnect IDs are per client connection. Keep every range disjoint so nothing collides:
// sim-object definitions/requests 1-9, client-data string defs/requests 100+, float defs/requests 1000+,
// client-data area IDs 10+ (their own namespace), client events 1-9.
const DEF_TELEMETRY = 1;
const DEF_TITLE = 2;
const REQ_TELEMETRY = 1;
const REQ_TITLE = 2;
const EVT_AIRCRAFT_LOADED = 1;
const AREA_ID_BASE = 10;
const STRING_ID_BASE = 100;
const FLOAT_ID_BASE = 1000;

const TELEMETRY_VARS: [name: string, unit: string][] = [
  ['INDICATED ALTITUDE', 'feet'],
  ['HEADING INDICATOR', 'degrees'],
  ['AIRSPEED INDICATED', 'knots'],
  ['VERTICAL SPEED', 'feet per minute'],
  ['GROUND VELOCITY', 'knots'],
  ['PLANE LATITUDE', 'degrees'],
  ['PLANE LONGITUDE', 'degrees'],
  ['GPS GROUND TRUE TRACK', 'degrees'],
  ['PLANE ALT ABOVE GROUND', 'feet'],
  ['SIM ON GROUND', 'bool'],
  ['FUEL TOTAL QUANTITY WEIGHT', 'pounds'],
  ['G FORCE', 'GForce'],
];
const LB_TO_KG = 0.45359237;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs a SimConnect call; a throw (e.g. socket already gone) is logged, never propagated. */
function guard(what: string, fn: () => unknown): void {
  try { fn(); } catch (e) { console.warn(`SimConnect ${what} failed: ${errMsg(e)}`); }
}

/** node-simconnect adapter for MobiFlight's client-data channels. */
class SimConnectClientDataTransport implements ClientDataTransport {
  private readonly areaIds = new Map<string, number>();
  private readonly stringDefs = new Map<number, number>();
  private readonly stringHandlers = new Map<number, (s: string) => void>();
  private readonly floatHandlers = new Map<number, { areaId: number; index: number }>();
  private readonly floatCbs = new Map<number, (index: number, value: number) => void>();
  private readonly floatCounts = new Map<number, number>();
  private nextString = STRING_ID_BASE;
  private nextFloat = FLOAT_ID_BASE;

  constructor(private readonly h: SimConnectConnection) {}

  createArea(name: string, _size: number): Promise<number> {
    // The MobiFlight WASM module creates every area; we only map the name.
    let id = this.areaIds.get(name);
    if (id === undefined) {
      id = AREA_ID_BASE + this.areaIds.size;
      this.areaIds.set(name, id);
      const areaId = id;
      guard(`mapClientDataNameToID(${name})`, () => this.h.mapClientDataNameToID(name, areaId));
    }
    return Promise.resolve(id);
  }

  writeString(areaId: number, s: string): void {
    const def = this.stringDef(areaId);
    const buf = Buffer.alloc(MF_MESSAGE_SIZE);
    buf.write(s.slice(0, MF_MESSAGE_SIZE - 1), 'latin1');
    guard('setClientData', () => this.h.setClientData(areaId, def, 0, 0, MF_MESSAGE_SIZE, buf));
  }

  onString(areaId: number, cb: (s: string) => void): void {
    const def = this.stringDef(areaId);
    const req = this.nextString++;
    this.stringHandlers.set(req, cb);
    // Every set is delivered (no CHANGED flag) so identical consecutive responses aren't lost.
    guard('requestClientData(string)', () => this.h.requestClientData(
      areaId, req, def, ClientDataPeriod.ON_SET, ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_DEFAULT));
  }

  defineFloats(areaId: number, count: number): void {
    const have = this.floatCounts.get(areaId) ?? 0;
    for (let i = have; i < count; i++) {
      const id = this.nextFloat++; // used as both definition ID and request ID
      this.floatHandlers.set(id, { areaId, index: i });
      guard('addToClientDataDefinition(float)', () => this.h.addToClientDataDefinition(id, i * 4, 4));
      guard('requestClientData(float)', () => this.h.requestClientData(
        areaId, id, id, ClientDataPeriod.ON_SET, ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_CHANGED));
    }
    if (count > have) this.floatCounts.set(areaId, count);
  }

  onFloat(areaId: number, cb: (index: number, value: number) => void): void {
    this.floatCbs.set(areaId, cb);
  }

  dispatch(d: RecvSimObjectData): void {
    const str = this.stringHandlers.get(d.requestID);
    if (str) {
      str(d.data.readString(Math.min(MF_MESSAGE_SIZE, d.data.remaining())));
      return;
    }
    const f = this.floatHandlers.get(d.requestID);
    if (f) this.floatCbs.get(f.areaId)?.(f.index, d.data.readFloat32());
  }

  private stringDef(areaId: number): number {
    let def = this.stringDefs.get(areaId);
    if (def === undefined) {
      def = this.nextString++;
      this.stringDefs.set(areaId, def);
      const d = def;
      guard('addToClientDataDefinition(string)', () => this.h.addToClientDataDefinition(d, 0, MF_MESSAGE_SIZE));
    }
    return def;
  }
}

/** Real sim source: SimConnect for telemetry/aircraft, the MobiFlight WASM module for every control read/write. */
export class SimConnectSim extends EventEmitter<SimEvents> implements SimSource {
  private readonly retryMs: number;
  private running = false;
  private connected = false;
  /** Bumped on every connect attempt, loss and stop; stale callbacks compare against it and bail. */
  private gen = 0;
  private handle: SimConnectConnection | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private mf: MobiFlightClient | null = null;
  private mfTimer: ReturnType<typeof setInterval> | null = null;
  private waitingLogged = false;
  private title: string | null = null;
  private readonly watches = new Map<string, Set<string>>();
  private watched = new Set<string>();
  private readonly last = new Map<string, number>();

  constructor(opts: { retryMs?: number } = {}) {
    super();
    this.retryMs = opts.retryMs ?? 5000;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tryConnect();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.gen++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.teardown();
    this.connected = false;
  }

  watch(owner: string, rpns: string[]): void {
    const before = this.watches.get(owner) ?? new Set<string>();
    const next = new Set(rpns);
    this.watches.set(owner, next);
    const union = new Set<string>();
    for (const s of this.watches.values()) for (const r of s) union.add(r);
    const changed = union.size !== this.watched.size || [...union].some(r => !this.watched.has(r));
    for (const r of this.watched) if (!union.has(r)) this.last.delete(r);
    this.watched = union;
    if (changed) this.mf?.setWatched([...union]);
    if (!this.connected) return;
    // Ruling R8: newly added to THIS owner → emit the last known value now (unknown ones arrive from MobiFlight).
    for (const r of next) {
      const v = this.last.get(r);
      if (!before.has(r) && v !== undefined) this.emit('value', r, v);
    }
  }

  execute(rpn: string): Promise<void> {
    if (!this.connected) return Promise.reject(new Error('Sim not connected'));
    if (!this.mf?.isReady) return Promise.reject(new Error('MobiFlight not ready'));
    try {
      this.mf.execute(rpn);
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  // ---- connection lifecycle ----

  private async tryConnect(): Promise<void> {
    const gen = ++this.gen;
    let h: SimConnectConnection;
    try {
      h = await this.openConnection();
    } catch (e) {
      if (gen !== this.gen || !this.running) return;
      if (!this.waitingLogged) {
        console.log(`Waiting for MSFS (SimConnect: ${errMsg(e)}); retrying every ${this.retryMs / 1000} s`);
        this.waitingLogged = true;
      }
      this.scheduleRetry();
      return;
    }
    if (gen !== this.gen || !this.running) { guard('close', () => h.close()); return; }
    this.onOpen(h, gen);
  }

  /** Like node-simconnect's open(), but also settles if the socket closes or the handshake stalls. */
  private openConnection(): Promise<SimConnectConnection> {
    return new Promise((resolve, reject) => {
      const h = new SimConnectConnection(APP_NAME, Protocol.KittyHawk);
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        guard('close', () => h.close());
        reject(e);
      };
      const timer = setTimeout(() => fail(new Error('open timed out')), OPEN_TIMEOUT_MS);
      h.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(h);
      });
      h.on('error', fail); // stays attached: after open, fail() is a no-op and onOpen's handlers take over
      h.on('close', () => fail(new Error('connection closed')));
      try { h.connect(); } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); }
    });
  }

  private onOpen(h: SimConnectConnection, gen: number): void {
    this.handle = h;
    this.connected = true;
    this.waitingLogged = false;
    console.log('Connected to MSFS via SimConnect');

    const transport = new SimConnectClientDataTransport(h);
    h.on('quit', () => this.lost(gen, 'sim quit'));
    h.on('close', () => this.lost(gen, 'connection closed'));
    h.on('error', (e: Error) => { console.warn(`SimConnect error: ${e.message}`); this.lost(gen, 'socket error'); });
    h.on('exception', (ex: RecvException) => {
      console.warn(`SimConnect exception ${ex.exceptionName} (${ex.exception}) sendId=${ex.sendId} index=${ex.index}`);
    });
    h.on('simObjectData', (d: RecvSimObjectData) => { if (gen === this.gen) this.onSimObjectData(d); });
    const onEvt = (e: RecvEvent) => {
      if (gen === this.gen && e.clientEventId === EVT_AIRCRAFT_LOADED) this.requestTitle();
    };
    h.on('event', onEvt);
    h.on('eventFilename', onEvt); // AircraftLoaded arrives as a filename event
    h.on('clientData', (d: RecvSimObjectData) => {
      if (gen !== this.gen) return;
      try { transport.dispatch(d); } catch (e) { console.warn(`MobiFlight data error: ${errMsg(e)}`); }
    });

    const user = SimConnectConstants.OBJECT_ID_USER;
    for (const [name, unit] of TELEMETRY_VARS) {
      guard(`addToDataDefinition(${name})`, () => h.addToDataDefinition(DEF_TELEMETRY, name, unit, SimConnectDataType.FLOAT64));
    }
    guard('addToDataDefinition(TITLE)', () => h.addToDataDefinition(DEF_TITLE, 'TITLE', null, SimConnectDataType.STRING256));
    guard('requestDataOnSimObject(telemetry)', () => h.requestDataOnSimObject(
      REQ_TELEMETRY, DEF_TELEMETRY, user, SimConnectPeriod.SIM_FRAME, 0, 0, 5, 0));
    guard('subscribeToSystemEvent(AircraftLoaded)', () => h.subscribeToSystemEvent(EVT_AIRCRAFT_LOADED, 'AircraftLoaded'));

    this.emit('status', 'connected');
    this.requestTitle();
    this.startMobiFlight(transport, gen);
  }

  private startMobiFlight(transport: ClientDataTransport, gen: number, opts?: MobiFlightOptions): void {
    const mf = new MobiFlightClient(transport, APP_NAME, opts);
    this.mf = mf;
    let warned = false;
    mf.on('value', (rpn, v) => this.onMfValue(rpn, v));
    mf.on('ready', () => { warned = false; console.log('MobiFlight WASM module connected'); });
    // Lost sync fence: what we showed is no longer a sim readback → unknown until MobiFlight re-fences.
    mf.on('stale', () => this.forgetValues());
    mf.on('lost', () => this.forgetValues()); // the interval below re-handshakes
    mf.setWatched([...this.watched]);
    mf.connect().catch((e: unknown) => console.warn(`MobiFlight connect failed: ${errMsg(e)}`));
    // Runs for the whole connection: (re)sends the handshake whenever the client isn't ready — the module
    // loaded after us, or MobiFlight gave up after repeated lost Pongs.
    this.mfTimer = setInterval(() => {
      if (gen !== this.gen) {
        if (this.mfTimer) clearInterval(this.mfTimer);
        this.mfTimer = null;
        return;
      }
      if (mf.isReady) return;
      if (!warned) {
        console.warn('MobiFlight WASM module not responding — is it installed in Community?');
        warned = true;
      }
      mf.connect().catch((e: unknown) => console.warn(`MobiFlight connect failed: ${errMsg(e)}`));
    }, MF_TIMEOUT_MS);
  }

  /** Drops every cached readback and tells consumers those values are unknown. */
  private forgetValues(): void {
    const rpns = [...this.last.keys()];
    this.last.clear();
    if (this.connected && rpns.length > 0) this.emit('unknown', rpns);
  }

  private requestTitle(): void {
    const h = this.handle;
    if (!h) return;
    guard('requestDataOnSimObject(title)', () => h.requestDataOnSimObject(
      REQ_TITLE, DEF_TITLE, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE));
  }

  private onSimObjectData(d: RecvSimObjectData): void {
    try {
      if (d.requestID === REQ_TELEMETRY) {
        const b = d.data;
        const t: Telemetry = {
          altFt: b.readFloat64(), hdgDeg: b.readFloat64(), iasKt: b.readFloat64(), vsFpm: b.readFloat64(),
          gsKt: b.readFloat64(), lat: b.readFloat64(), lon: b.readFloat64(), trackDeg: b.readFloat64(),
          aglFt: b.readFloat64(), onGround: b.readFloat64() !== 0, fuelKg: b.readFloat64() * LB_TO_KG,
          gForce: b.readFloat64(),
        };
        this.emit('telemetry', t);
      } else if (d.requestID === REQ_TITLE) {
        const title = d.data.readString256();
        if (title !== this.title) {
          this.title = title;
          this.emit('aircraft', title);
        }
      }
    } catch (e) {
      console.warn(`SimConnect data error: ${errMsg(e)}`);
    }
  }

  private onMfValue(rpn: string, v: number): void {
    if (!this.connected || !this.watched.has(rpn) || this.last.get(rpn) === v) return;
    this.last.set(rpn, v);
    this.emit('value', rpn, v);
  }

  private lost(gen: number, reason: string): void {
    if (gen !== this.gen) return;
    this.gen++;
    this.teardown();
    if (this.connected) {
      this.connected = false;
      console.log(`Lost MSFS connection (${reason}); retrying every ${this.retryMs / 1000} s`);
      this.waitingLogged = true;
      this.emit('status', 'disconnected');
      this.emit('aircraft', null);
    }
    this.scheduleRetry();
  }

  private teardown(): void {
    if (this.mfTimer) clearInterval(this.mfTimer);
    this.mfTimer = null;
    this.mf?.dispose();
    this.mf = null;
    const h = this.handle;
    this.handle = null;
    if (h) guard('close', () => h.close());
    this.last.clear();
    this.title = null;
  }

  private scheduleRetry(): void {
    if (!this.running || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.tryConnect();
    }, this.retryMs);
  }
}
