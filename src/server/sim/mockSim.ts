import { EventEmitter } from 'node:events';
import type { Route, Telemetry } from '../../shared/types';
import type { SimEvents, SimSource } from './simSource';

export interface MockOptions {
  title?: string;
  tickMs?: number;
  dropWritesMatching?: RegExp;
  writeDelayMs?: number;
  route?: Route | null;
}

const READ_RE = /^\s*\(L:([A-Za-z0-9_]+)\s*(?:,[^)]*)?\)\s*$/;
const WRITE_RE = /^\s*(-?\d+(?:\.\d+)?)\s*\(>L:([A-Za-z0-9_]+)\s*(?:,[^)]*)?\)\s*$/;

const GS_KT = 450;
const GEAR_TRAVEL_MS = 8000;
const NM_PER_DEG = 60;
const CIRCLE_CENTER = { lat: 51.47, lon: -0.45 };
const CIRCLE_RADIUS_DEG = 0.1;
const CIRCLE_PERIOD_MS = 120_000;

const toRad = (d: number) => (d * Math.PI) / 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;

/** Mimics a tiny subset of RPN (L-var reads/writes) and flies a simple flight path. */
export class MockSim extends EventEmitter<SimEvents> implements SimSource {
  private readonly title: string;
  private readonly tickMs: number;
  private readonly drop?: RegExp;
  private readonly writeDelayMs: number;
  private route: Route | null;
  private connected = false;
  private started = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly vars = new Map<string, number>();
  private readonly watches = new Map<string, Set<string>>();
  private readonly pending = new Set<{ timer: ReturnType<typeof setTimeout>; done: () => void }>();
  // flight state
  private lat = CIRCLE_CENTER.lat;
  private lon = CIRCLE_CENTER.lon + CIRCLE_RADIUS_DEG;
  private nextFix = 1;
  private trackDeg = 0;
  private circleAngle = 0;

  constructor(opts: MockOptions = {}) {
    super();
    this.title = opts.title ?? 'Mock A380';
    this.tickMs = opts.tickMs ?? 250;
    this.drop = opts.dropWritesMatching;
    this.writeDelayMs = opts.writeDelayMs ?? 0;
    this.route = opts.route ?? null;
    this.resetFlight();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.connect();
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const p of [...this.pending]) { clearTimeout(p.timer); p.done(); }
    this.pending.clear();
  }

  setRoute(r: Route | null): void {
    this.route = r;
    this.resetFlight();
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.emit('status', 'disconnected');
    this.emit('aircraft', null);
  }

  reconnect(): void {
    if (this.connected || !this.started) return;
    this.connect();
  }

  watch(owner: string, rpns: string[]): void {
    // Ruling R8: emit the current value for every rpn newly added to THIS owner's set,
    // even if another owner already had it in the union.
    const before = this.watches.get(owner) ?? new Set<string>();
    const next = new Set(rpns);
    this.watches.set(owner, next);
    if (!this.connected) return;
    for (const rpn of next) if (!before.has(rpn)) this.emitCurrent(rpn);
  }

  execute(rpn: string): Promise<void> {
    if (!this.connected) return Promise.reject(new Error('Sim not connected'));
    const m = WRITE_RE.exec(rpn);
    if (!m || (this.drop && this.drop.test(rpn))) return Promise.resolve();
    const name = m[2]!;
    const value = Number(m[1]);
    if (this.writeDelayMs <= 0) { this.setVar(name, value); return Promise.resolve(); }
    return new Promise<void>((resolve) => {
      const entry = {
        timer: setTimeout(() => { this.pending.delete(entry); this.setVar(name, value); resolve(); }, this.writeDelayMs),
        done: resolve,
      };
      this.pending.add(entry);
    });
  }

  // ---- internals ----

  private connect(): void {
    this.connected = true;
    this.emit('status', 'connected');
    this.emit('aircraft', this.title);
    for (const rpn of this.watchedUnion()) this.emitCurrent(rpn);
  }

  private watchedUnion(): Set<string> {
    const u = new Set<string>();
    for (const s of this.watches.values()) for (const r of s) u.add(r);
    return u;
  }

  private varName(rpn: string): string | null {
    const m = READ_RE.exec(rpn);
    return m ? m[1]! : null;
  }

  private emitCurrent(rpn: string): void {
    const name = this.varName(rpn);
    if (name !== null) this.emit('value', rpn, this.vars.get(name) ?? 0);
  }

  private setVar(name: string, value: number): void {
    const changed = (this.vars.get(name) ?? 0) !== value;
    this.vars.set(name, value);
    if (!changed || !this.connected) return;
    for (const rpn of this.watchedUnion()) if (this.varName(rpn) === name) this.emit('value', rpn, value);
  }

  private tick(): void {
    this.stepGear();
    if (!this.connected) return;
    this.stepFlight();
    const t: Telemetry = {
      altFt: 35000, hdgDeg: this.trackDeg, iasKt: 280, vsFpm: 0, gsKt: GS_KT,
      lat: this.lat, lon: this.lon, trackDeg: this.trackDeg,
    };
    this.emit('telemetry', t);
  }

  private stepGear(): void {
    const target = this.vars.get('MOCK_GEAR') ?? 0;
    const cur = this.vars.get('MOCK_GEAR_ACTUAL') ?? 0;
    if (cur === target) return;
    const step = this.tickMs / GEAR_TRAVEL_MS;
    const next = cur < target ? Math.min(target, cur + step) : Math.max(target, cur - step);
    this.setVar('MOCK_GEAR_ACTUAL', next);
  }

  private resetFlight(): void {
    const fixes = this.route?.fixes ?? [];
    if (fixes.length >= 2) {
      this.lat = fixes[0]!.lat; this.lon = fixes[0]!.lon; this.nextFix = 1;
      this.trackDeg = this.bearingTo(fixes[1]!.lat, fixes[1]!.lon);
    } else {
      this.circleAngle = 0;
      this.lat = CIRCLE_CENTER.lat; this.lon = CIRCLE_CENTER.lon + CIRCLE_RADIUS_DEG;
      this.trackDeg = 0;
    }
  }

  private bearingTo(lat: number, lon: number): number {
    const dx = (lon - this.lon) * Math.cos(toRad(this.lat));
    const dy = lat - this.lat;
    return norm360((Math.atan2(dx, dy) * 180) / Math.PI);
  }

  private stepFlight(): void {
    const fixes = this.route?.fixes ?? [];
    if (fixes.length < 2) {
      // No route: circle anticlockwise around the default centre.
      this.circleAngle += (2 * Math.PI * this.tickMs) / CIRCLE_PERIOD_MS;
      const a = this.circleAngle;
      this.lat = CIRCLE_CENTER.lat + CIRCLE_RADIUS_DEG * Math.sin(a);
      this.lon = CIRCLE_CENTER.lon + (CIRCLE_RADIUS_DEG * Math.cos(a)) / Math.cos(toRad(CIRCLE_CENTER.lat));
      // velocity in (east, north) = (-sin a, cos a)
      this.trackDeg = norm360((Math.atan2(-Math.sin(a), Math.cos(a)) * 180) / Math.PI);
      return;
    }
    // Route: step toward next fix; after the last fix, loop back to the first.
    let remainingNm = (GS_KT * this.tickMs) / 3_600_000;
    while (remainingNm > 0) {
      const target = fixes[this.nextFix]!;
      const dxNm = (target.lon - this.lon) * Math.cos(toRad(this.lat)) * NM_PER_DEG;
      const dyNm = (target.lat - this.lat) * NM_PER_DEG;
      const dist = Math.hypot(dxNm, dyNm);
      this.trackDeg = this.bearingTo(target.lat, target.lon);
      if (dist > remainingNm) {
        const f = remainingNm / dist;
        this.lat += (target.lat - this.lat) * f;
        this.lon += (target.lon - this.lon) * f;
        return;
      }
      this.lat = target.lat; this.lon = target.lon;
      remainingNm -= dist;
      this.nextFix += 1;
      if (this.nextFix >= fixes.length) {
        this.nextFix = 1;
        this.lat = fixes[0]!.lat; this.lon = fixes[0]!.lon;
        return;
      }
    }
  }
}
