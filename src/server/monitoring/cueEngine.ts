import type { Briefing, CueKind, Telemetry } from '../../shared/types';

export interface CueOut { kind: CueKind; text: string; detail?: string }
export interface CueInput {
  t: Telemetry;
  /** Current position value of a control id (e.g. 'gear' -> 'DOWN'), null if unknown or not mapped. */
  control: (id: string) => string | null;
  briefing: Briefing;
  /** FCU selected altitude (ft) if a readout provides it. */
  selectedAltFt: number | null;
}

/** Gate criteria for the 1000 ft / 500 ft stabilised-approach checks. */
export const GATE = { maxSinkFpm: 1100, speedBelowKt: 5, speedAboveKt: 10, landingFlaps: ['3', 'FULL'] };
const POS_CLIMB_FPM = 300;
const ROLL_START_KT = 40;
/** Below this ground speed on the ground the landing rollout is over (or there wasn't one). */
const ROLLOUT_END_KT = 30;

type Phase = 'ground' | 'roll' | 'air' | 'rollout';

/**
 * Turns telemetry + control states into Pilot Monitoring callout prompts and reminders.
 * Pure apart from its own flight state: feed it every telemetry sample. Each cue fires once per flight
 * (gates/minimums once per approach; a go-around re-arms them).
 */
export class CueEngine {
  private phase: Phase = 'ground';
  private fired = new Set<string>();
  private prev: Telemetry | null = null;
  private approachLowAgl = Infinity;
  private selAltArmed = true;
  private lastSelAlt: number | null = null;
  /** From lift-off (or a go-around) until the flaps first reach 0: when F/S speed reminders make sense. */
  private departing = false;

  reset(): void {
    this.phase = 'ground';
    this.fired.clear();
    this.prev = null;
    this.approachLowAgl = Infinity;
    this.selAltArmed = true;
    this.lastSelAlt = null;
    this.departing = false;
  }

  update(input: CueInput): CueOut[] {
    const { t, briefing: b } = input;
    const out: CueOut[] = [];
    const prev = this.prev;
    this.prev = t;
    if (t.onGround === undefined || !prev) return out;
    const once = (key: string, cue: CueOut) => { if (!this.fired.has(key)) { this.fired.add(key); out.push(cue); } };
    const crossedUp = (level: number | null, v = t.altFt, pv = prev.altFt) => level !== null && pv < level && v >= level;
    const crossedDown = (level: number | null, v = t.altFt, pv = prev.altFt) => level !== null && pv > level && v <= level;
    const agl = t.aglFt ?? null;
    const ctl = input.control;

    switch (this.phase) {
      case 'ground':
        if (t.onGround && t.iasKt >= ROLL_START_KT && t.iasKt > prev.iasKt) this.phase = 'roll';
        else if (!t.onGround) this.phase = 'air'; // started airborne (e.g. sim loaded in flight)
        break;

      case 'roll':
        if (crossedUp(100, t.iasKt, prev.iasKt)) once('100kt', { kind: 'call', text: '100 knots' });
        if (crossedUp(b.v1, t.iasKt, prev.iasKt)) once('v1', { kind: 'call', text: 'V1' });
        if (crossedUp(b.vr, t.iasKt, prev.iasKt)) once('vr', { kind: 'call', text: 'Rotate' });
        if (!t.onGround) { this.phase = 'air'; this.departing = true; break; }
        if (t.iasKt < 30 && prev.iasKt >= 30) {
          // Slowed right down on the runway: rejected takeoff (or just a taxi blip below 40 kt).
          if (this.fired.has('100kt')) out.push({ kind: 'warn', text: 'Stop - rejected takeoff', detail: 'Reverse green, decel' });
          this.reset();
        }
        break;

      case 'rollout':
        if (crossedDown(70, t.iasKt, prev.iasKt)) once('70kt', { kind: 'call', text: '70 knots' });
        if (t.gsKt < ROLLOUT_END_KT) {
          const left: string[] = [];
          if (ctl('spoilers_arm') === 'ARMED') left.push('ground spoilers disarm');
          if (ctl('flaps') !== null && ctl('flaps') !== '0') left.push('flaps up');
          if (ctl('strobe') === 'ON') left.push('strobe AUTO');
          out.push({ kind: 'action', text: 'Runway vacated? After-landing flow', detail: left.length ? left.join(', ') : undefined });
          this.reset();
          this.prev = t;
        }
        if (!t.onGround) this.phase = 'air'; // bounced or touch-and-go
        break;
    }
    if (this.phase === 'air') this.airborne(input, prev, out, once, crossedUp, crossedDown);
    return out;
  }

  /** Everything evaluated while airborne, including spotting the touchdown. */
  private airborne(input: CueInput, prev: Telemetry, out: CueOut[], once: (k: string, c: CueOut) => void,
    crossedUp: (l: number | null, v?: number, pv?: number) => boolean, crossedDown: (l: number | null, v?: number, pv?: number) => boolean): void {
    const { t, briefing: b, control: ctl } = input;
    const agl = t.aglFt ?? null;
    // Go-around: climbing away after getting low on the approach (checked first so it isn't a "positive climb")
    if (agl !== null && t.vsFpm > 500 && this.approachLowAgl < 1500 && agl > this.approachLowAgl + 200) {
      out.push({ kind: 'warn', text: 'Go around', detail: 'Flaps on PF command, positive climb, gear up' });
      for (const k of ['posclimb', 'gate1000', 'gate500', 'min100', 'minimum', 'fspeed', 'sspeed']) this.fired.delete(k);
      this.approachLowAgl = Infinity;
      this.departing = true;
    }
    // Takeoff / go-around climb-out
    if (t.vsFpm > POS_CLIMB_FPM && (agl === null || agl > 30)) {
      once('posclimb', {
        kind: 'call', text: 'Positive climb',
        ...(ctl('gear') !== 'UP' ? { detail: 'Gear UP on PF command' } : {}),
      });
    }
    // F/S: clean-up reminders, only on the departure (or go-around) climb - never when configuring for landing.
    if (ctl('flaps') === '0') this.departing = false;
    if (this.departing && b.f !== null && t.vsFpm > 0 && ['2', '3'].includes(ctl('flaps') ?? '') && t.iasKt >= b.f) {
      once('fspeed', { kind: 'action', text: 'F speed', detail: 'Flaps 1 on PF command' });
    }
    if (this.departing && b.s !== null && t.vsFpm > 0 && ctl('flaps') === '1' && t.iasKt >= b.s) {
      once('sspeed', { kind: 'action', text: 'S speed', detail: 'Flaps 0 on PF command' });
    }
    if (crossedUp(b.transAltFt)) once('transalt', { kind: 'action', text: 'Transition altitude', detail: 'Baro STD - both sides' });
    if (crossedDown(b.transLevelFt)) once('translevel', { kind: 'action', text: 'Transition level', detail: 'Baro QNH - both sides, cross-check' });
    if (crossedUp(10_000) && ctl('landing_lights') !== 'OFF') once('fl100up', { kind: 'action', text: 'Passing 10,000', detail: 'Landing lights OFF' });
    if (crossedDown(10_000) && ctl('landing_lights') !== 'ON') once('fl100down', { kind: 'action', text: 'Passing 10,000', detail: 'Landing lights ON' });

    // "1000 to go" towards the FCU altitude
    const sel = input.selectedAltFt;
    if (sel !== null) {
      if (sel !== this.lastSelAlt) { this.lastSelAlt = sel; this.selAltArmed = Math.abs(sel - t.altFt) > 1000; }
      const gap = Math.abs(sel - t.altFt);
      const closing = Math.abs(sel - prev.altFt) > gap;
      if (this.selAltArmed && closing && gap <= 1000 && gap > 200) {
        this.selAltArmed = false;
        out.push({ kind: 'call', text: '1000 to go', detail: `${Math.round(sel).toLocaleString('en-GB')} ft selected` });
      }
    }

    // Approach: gates and minimums
    if (agl !== null && t.vsFpm < -200 && agl < 2500) this.approachLowAgl = Math.min(this.approachLowAgl, agl);
    if (agl !== null && this.approachLowAgl < 2500) {
      for (const gate of [1000, 500]) {
        if (crossedDown(gate, agl, prev.aglFt ?? agl)) once(`gate${gate}`, this.gate(gate, input));
      }
      if (b.minimumsFt !== null && t.vsFpm < 0) {
        if (crossedDown(b.minimumsFt + 100)) once('min100', { kind: 'call', text: '100 above' });
        if (crossedDown(b.minimumsFt)) once('minimum', { kind: 'call', text: 'Minimum', detail: 'PF: Continue or Go around' });
      }
    }
    if (t.onGround) {
      if (t.gsKt < ROLLOUT_END_KT) {
        // "Landed" at taxi speed: the sim reported airborne while the aircraft loaded or was moved.
        // Not a landing - start over on the ground so the next takeoff is called.
        this.reset();
        this.prev = t;
        return;
      }
      this.phase = 'rollout';
      out.push({ kind: 'call', text: 'Spoilers', detail: 'Then: Reverse green - Decel' });
    }
  }

  private gate(ft: number, { t, control, briefing }: CueInput): CueOut {
    const bad: string[] = [];
    const gear = control('gear_actual') ?? control('gear');
    if (gear !== null && gear !== 'DOWN') bad.push('gear not down');
    const flaps = control('flaps');
    if (flaps !== null && !GATE.landingFlaps.includes(flaps)) bad.push(`flaps ${flaps}`);
    if (t.vsFpm < -GATE.maxSinkFpm) bad.push(`sink ${Math.round(-t.vsFpm)} fpm`);
    if (briefing.vapp !== null) {
      const d = Math.round(t.iasKt - briefing.vapp);
      if (d < -GATE.speedBelowKt || d > GATE.speedAboveKt) bad.push(`speed ${d > 0 ? '+' : ''}${d}`);
    }
    const spoilers = control('spoilers');
    if (spoilers !== null && spoilers !== 'RET') bad.push('speedbrake out');
    return bad.length === 0
      ? { kind: 'ok', text: `${ft} - stable` }
      : { kind: 'warn', text: `${ft} - not stable`, detail: bad.join(', ') };
  }
}
