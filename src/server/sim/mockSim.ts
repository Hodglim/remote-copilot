import { EventEmitter } from 'node:events';
import type { Route, Telemetry } from '../../shared/types';
import type { SimEvents, SimSource } from './simSource';
import { distanceNm } from '../../shared/geo';
import { runMiniRpn } from './miniRpn';

export interface MockOptions {
  title?: string;
  tickMs?: number;
  dropWritesMatching?: RegExp;
  writeDelayMs?: number;
  route?: Route | null;
  /**
   * 'cruise' (default): level at FL350, 450 kt, flying the route's fixes in a loop.
   * 'full': a whole flight - takeoff roll, climb, cruise, 3-degree descent, landing, rollout - origin to destination, then again.
   */
  profile?: 'cruise' | 'full';
  /** Sim seconds per real second in the 'full' profile (e.g. 10 to get through cruise quickly). */
  rate?: number;
}

/** Mock full-profile numbers (roughly A380-like). */
const FULL = {
  holdS: 15, rollAccelKtS: 3, vr: 150, climbFpm: 2500, maxDescentFpm: 3500, glideFtPerNm: 318,
  accelKtS: 2, rolloutDecelKtS: 4, parkedS: 40, taxiS: 20, taxiKt: 12, flareAglFt: 50, flareFpm: 150, aimNm: 0.7, defaultCruiseFt: 35000, defaultFuelKg: 180_000,
  burnKgH: { ground: 1_500, climb: 18_000, cruise: 11_000, descent: 3_000 },
};
type FullPhase = 'hold' | 'taxi' | 'roll' | 'air' | 'rollout' | 'taxiIn' | 'parked';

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
  private readonly profile: 'cruise' | 'full';
  private readonly rate: number;
  // full-profile state
  private path: { lat: number; lon: number }[] = [];
  private pathDist: number[] = [];
  private flown = 0;
  private phase: FullPhase = 'hold';
  private phaseT = 0;
  private ias = 0;
  private alt = 0;
  private vs = 0;
  private fuel: number = FULL.defaultFuelKg;
  /** Sink rate at the moment of touchdown, for one sample's G-force spike. */
  private touchdownFpm: number | null = null;

  constructor(opts: MockOptions = {}) {
    super();
    this.title = opts.title ?? 'Mock A380';
    this.tickMs = opts.tickMs ?? 250;
    this.drop = opts.dropWritesMatching;
    this.writeDelayMs = opts.writeDelayMs ?? 0;
    this.route = opts.route ?? null;
    this.profile = opts.profile ?? 'cruise';
    this.rate = opts.rate ?? 1;
    this.vars.set('MOCK_COM_ACTIVE', 118.7);
    this.vars.set('MOCK_COM_STBY', 121.8);
    this.vars.set('MOCK_XPDR', 2000);
    if (this.profile === 'full') {
      // Ready for departure: gear down, flaps 2.
      this.vars.set('MOCK_GEAR', 1);
      this.vars.set('MOCK_GEAR_ACTUAL', 1);
      this.vars.set('MOCK_FLAPS', 2);
    }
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
    if (this.drop && this.drop.test(rpn)) return Promise.resolve();
    if (!m) {
      // Anything beyond "N (>L:X)": a tiny RPN subset (L-var reads/writes, arithmetic, if{}), K-events ignored.
      runMiniRpn(rpn, (n) => this.vars.get(n) ?? 0, (n, v) => this.setVar(n, v));
      return Promise.resolve();
    }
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
    if (this.profile === 'full' && this.path.length >= 2) { this.tickFull(); return; }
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
    this.resetFull();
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

  // ---- 'full' profile ----

  private resetFull(): void {
    const r = this.route;
    const pts: { ident: string; lat: number; lon: number }[] = r ? [r.origin, ...r.fixes, r.destination] : [];
    this.path = pts.filter((p, i) => i === 0 || p.lat !== pts[i - 1]!.lat || p.lon !== pts[i - 1]!.lon);
    this.pathDist = [0];
    for (let i = 1; i < this.path.length; i++) this.pathDist.push(this.pathDist[i - 1]! + distanceNm(this.path[i - 1]!, this.path[i]!));
    this.flown = 0; this.phase = 'hold'; this.phaseT = 0; this.ias = 0; this.vs = 0;
    this.alt = r?.plan?.originElevFt ?? 0;
    this.fuel = r?.plan?.fuel.takeoff ?? r?.plan?.fuel.block ?? FULL.defaultFuelKg;
    if (this.path.length >= 2) { this.lat = this.path[0]!.lat; this.lon = this.path[0]!.lon; this.trackDeg = this.bearingTo(this.path[1]!.lat, this.path[1]!.lon); }
  }

  private tickFull(): void {
    const dt = (this.tickMs / 1000) * this.rate;
    const total = this.pathDist.at(-1)!;
    const plan = this.route?.plan;
    const elevO = plan?.originElevFt ?? 0, elevD = plan?.destElevFt ?? 0;
    // Short routes get a lower cruise so there's still a level segment.
    const cruise = Math.min(plan?.cruiseAltFt ?? FULL.defaultCruiseFt, Math.max(elevO, elevD) + total * 0.4 * FULL.glideFtPerNm);
    const remaining = Math.max(0, total - this.flown);
    const elevHere = this.flown < total / 2 ? elevO : elevD;
    this.phaseT += dt;
    let burn = FULL.burnKgH.ground;

    switch (this.phase) {
      case 'hold':
        this.setVar('MOCK_BEACON', 1); // engines running
        if (this.phaseT >= FULL.holdS) this.setPhase('taxi');
        break;
      case 'taxi':
        this.ias = this.phaseT >= FULL.taxiS ? 0 : FULL.taxiKt;
        if (this.phaseT >= FULL.taxiS + 5) this.setPhase('roll');
        break;
      case 'roll':
        this.ias += FULL.rollAccelKtS * dt;
        burn = FULL.burnKgH.climb;
        if (this.ias >= FULL.vr) this.setPhase('air');
        break;
      case 'air': {
        // 3-degree path aimed a little short of the destination point, then a gentle flare.
        const glide = Math.max(elevD, elevD + (remaining - FULL.aimNm) * FULL.glideFtPerNm);
        let next = Math.min(cruise, this.alt + (FULL.climbFpm * dt) / 60, glide);
        next = Math.max(next, this.alt - (FULL.maxDescentFpm * dt) / 60);
        // Flare: once the next step would be below flare height, sink no faster than flareFpm.
        if (remaining < 3 && next - elevD < FULL.flareAglFt) next = Math.max(next, this.alt - (FULL.flareFpm * dt) / 60);
        this.vs = dt > 0 ? ((next - this.alt) / dt) * 60 : 0;
        this.alt = next;
        const descending = this.vs < -100;
        const target = remaining < 8 ? 140 : remaining < 15 ? 180
          : this.alt < 10_000 ? 250 : descending ? 290 : this.vs > 100 ? 300 : 280;
        this.ias += Math.max(-FULL.accelKtS * dt, Math.min(FULL.accelKtS * dt, target - this.ias));
        burn = this.vs > 100 ? FULL.burnKgH.climb : descending ? FULL.burnKgH.descent : FULL.burnKgH.cruise;
        if (remaining <= 0.05 || (remaining < 2 && this.alt <= elevD + 0.5)) {
          this.touchdownFpm = this.vs;
          this.alt = elevD; this.vs = 0; this.setPhase('rollout');
        }
        break;
      }
      case 'rollout':
        this.ias = Math.max(0, this.ias - FULL.rolloutDecelKtS * dt);
        if (this.ias <= FULL.taxiKt) { this.ias = FULL.taxiKt; this.setPhase('taxiIn'); }
        break;
      case 'taxiIn':
        if (this.phaseT >= FULL.taxiS) { this.ias = 0; this.setVar('MOCK_BEACON', 0); this.setPhase('parked'); }
        break;
      case 'parked':
        if (this.phaseT >= FULL.parkedS) { this.resetFull(); return this.tickFull(); }
        break;
    }

    const airborne = this.phase === 'air';
    const gs = this.ias * (airborne ? 1 + (this.alt / 1000) * 0.017 : 1);
    this.flown = Math.min(total, this.flown + (gs * dt) / 3600);
    this.placeOnPath();
    this.fuel = Math.max(0, this.fuel - (burn * dt) / 3600);
    const agl = Math.max(0, this.alt - elevHere);

    // FCU-ish values for the readouts in mock-a380.yaml.
    const descending = this.vs < -100;
    this.setVar('MOCK_FCU_SPD', Math.round(this.ias));
    this.setVar('MOCK_FCU_HDG', Math.round(this.trackDeg));
    this.setVar('MOCK_FCU_ALT', airborne && descending ? (remaining < 40 ? 3000 : 10000) : Math.round(cruise / 1000) * 1000);
    this.setVar('MOCK_FCU_VS', airborne ? Math.round(this.vs / 100) * 100 : 0);
    this.setVar('MOCK_AP1', airborne && agl > 500 && remaining > 3 ? 1 : 0);
    this.setVar('MOCK_ATHR', airborne || this.phase === 'roll' ? 1 : 0);

    this.emit('telemetry', {
      altFt: this.alt, hdgDeg: this.trackDeg, iasKt: this.ias, vsFpm: this.vs, gsKt: gs,
      lat: this.lat, lon: this.lon, trackDeg: this.trackDeg,
      aglFt: agl, onGround: !airborne, fuelKg: this.fuel,
      gForce: this.touchdownFpm !== null ? 1 + Math.abs(this.touchdownFpm) / 600 : 1,
    });
    this.touchdownFpm = null;
  }

  private setPhase(p: FullPhase): void { this.phase = p; this.phaseT = 0; }

  private placeOnPath(): void {
    let i = 0;
    while (i < this.pathDist.length - 2 && this.pathDist[i + 1]! < this.flown) i++;
    const a = this.path[i]!, b = this.path[i + 1]!;
    const seg = this.pathDist[i + 1]! - this.pathDist[i]!;
    const f = seg > 0 ? (this.flown - this.pathDist[i]!) / seg : 1;
    this.lat = a.lat + (b.lat - a.lat) * f;
    this.lon = a.lon + (b.lon - a.lon) * f;
    const dx = (b.lon - a.lon) * Math.cos(toRad(this.lat)), dy = b.lat - a.lat;
    if (dx !== 0 || dy !== 0) this.trackDeg = norm360((Math.atan2(dx, dy) * 180) / Math.PI);
  }
}
