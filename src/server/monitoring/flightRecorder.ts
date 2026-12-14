import type { AircraftLimits, Debrief, FlightPlan, Telemetry } from '../../shared/types';
import type { CueOut } from './cueEngine';
import { distanceNm } from '../../shared/geo';

const TAXI_KT = 5;
const STOPPED_KT = 1;
/** Back on the ground within this long after a touchdown = a bounce, not a new flight phase. */
const BOUNCE_MS = 15_000;
/** Highest G within this long after touchdown counts as the touchdown G. */
const TOUCHDOWN_G_MS = 2_000;
const PARKED_FALLBACK_MS = 60_000;

export interface RecorderInput {
  t: Telemetry;
  nowMs: number;
  control: (id: string) => string | null;
  limits: AircraftLimits | undefined;
}
export interface FlightContext { origin: string | null; destination: string | null; plan: FlightPlan | undefined }

/**
 * Builds the post-flight debrief from telemetry and the cues fired along the way.
 * update() returns true when the debrief changed in a way worth broadcasting (not every sample).
 */
export class FlightRecorder {
  private d: Debrief | null = null;
  private prev: Telemetry | null = null;
  private touchdownAt: number | null = null;
  private liftoffAfterTouchdownAt: number | null = null;
  private stoppedSince: number | null = null;
  private overFlap = false;

  constructor(private readonly context: () => FlightContext) {}

  current(): Debrief | null { return this.d; }

  /** Sim disconnected or aircraft changed: an unfinished flight is dropped; a finished debrief stays. */
  reset(): void {
    if (this.d && this.d.status !== 'complete') this.d = null;
    this.prev = null;
    this.touchdownAt = null;
    this.liftoffAfterTouchdownAt = null;
    this.stoppedSince = null;
    this.overFlap = false;
  }

  private start(status: Debrief['status'], i: RecorderInput): void {
    const c = this.context();
    this.d = {
      status, origin: c.origin, destination: c.destination,
      blockOffAt: status === 'taxi' ? i.nowMs : null, takeoffAt: null, landingAt: null, blockOnAt: null,
      takeoffFuelKg: null, landingFuelKg: null, plannedLandingFuelKg: c.plan?.fuel.landing ?? null, units: c.plan?.units ?? 'kg',
      maxAltFt: i.t.altFt, airDistanceNm: 0, touchdown: null, gates: [], goArounds: 0, rejectedTakeoff: false,
      flapOverspeeds: 0, maxFlapOverKt: 0, callouts: 0, checklists: [],
    };
    this.touchdownAt = null;
    this.overFlap = false;
  }

  /** Feed every cue the server pushes during the flight. */
  noteCue(c: CueOut): boolean {
    const d = this.d;
    if (!d || d.status === 'complete') return false;
    const gate = /^(\d+) - (stable|not stable)$/.exec(c.text);
    if (gate) { d.gates.push({ ft: Number(gate[1]), stable: gate[2] === 'stable', ...(c.detail ? { detail: c.detail } : {}) }); return true; }
    if (c.text === 'Go around') { d.goArounds++; return true; }
    if (c.text.startsWith('Stop - rejected takeoff')) { d.rejectedTakeoff = true; return true; }
    if (c.kind === 'call') d.callouts++;
    return false;
  }

  update(i: RecorderInput): boolean {
    const { t, nowMs } = i;
    const prev = this.prev;
    this.prev = t;
    if (t.onGround === undefined || !prev) return false;
    let changed = false;

    // Start of a flight: first taxi, or already airborne when the sim connected.
    if (!this.d || this.d.status === 'complete') {
      if (t.onGround && t.gsKt >= TAXI_KT) { this.start('taxi', i); return true; }
      if (!t.onGround && !this.d) { this.start('airborne', i); return true; }
      return false;
    }
    const d = this.d;
    d.maxAltFt = Math.max(d.maxAltFt, t.altFt);

    if (!t.onGround) {
      d.airDistanceNm += distanceNm(prev, t);
      if (d.status === 'taxi') {
        d.status = 'airborne'; d.takeoffAt = nowMs; d.takeoffFuelKg = t.fuelKg ?? null; changed = true;
      } else if (d.status === 'landed' && prev.onGround) {
        this.liftoffAfterTouchdownAt = nowMs; // bounce or touch-and-go: decided below
      }
      if (d.status === 'landed' && this.liftoffAfterTouchdownAt !== null && this.touchdownAt !== null
        && nowMs - this.touchdownAt > BOUNCE_MS) {
        d.status = 'airborne'; d.landingAt = null; d.landingFuelKg = null; d.touchdown = null; changed = true; // touch-and-go
      }
      changed = this.flapCheck(i) || changed;
    } else if (!prev.onGround) {
      // Touchdown
      if (d.status === 'landed' && this.touchdownAt !== null && nowMs - this.touchdownAt <= BOUNCE_MS && d.touchdown) {
        d.touchdown.bounces++;
      } else if (d.status === 'airborne') {
        d.status = 'landed'; d.landingAt = nowMs; d.landingFuelKg = t.fuelKg ?? null;
        d.touchdown = { vsFpm: Math.round(prev.vsFpm), g: t.gForce ?? null, iasKt: Math.round(prev.iasKt), bounces: 0 };
        this.touchdownAt = nowMs;
      }
      this.liftoffAfterTouchdownAt = null;
      changed = true;
    } else if (d.status === 'landed') {
      if (d.touchdown && this.touchdownAt !== null && nowMs - this.touchdownAt <= TOUCHDOWN_G_MS && t.gForce !== undefined) {
        if (d.touchdown.g === null || t.gForce > d.touchdown.g) { d.touchdown.g = t.gForce; changed = true; }
      }
      if (t.gsKt < STOPPED_KT) {
        this.stoppedSince ??= nowMs;
        const beacon = i.control('beacon');
        if (beacon === 'OFF' || (beacon === null && nowMs - this.stoppedSince >= PARKED_FALLBACK_MS)) {
          d.status = 'complete'; d.blockOnAt = nowMs; changed = true;
        }
      } else this.stoppedSince = null;
    }
    return changed;
  }

  /** Attach the checklist summary (called once, when the flight completes). */
  setChecklists(c: Debrief['checklists']): void { if (this.d) this.d.checklists = c; }

  private flapCheck(i: RecorderInput): boolean {
    const d = this.d!;
    const flaps = i.control('flaps');
    const vfe = flaps !== null ? i.limits?.vfe[flaps] : undefined;
    const over = vfe !== undefined ? Math.round(i.t.iasKt - vfe) : 0;
    if (over > 0) {
      d.maxFlapOverKt = Math.max(d.maxFlapOverKt, over);
      if (!this.overFlap) { this.overFlap = true; d.flapOverspeeds++; return true; }
    } else this.overFlap = false;
    return false;
  }
}
