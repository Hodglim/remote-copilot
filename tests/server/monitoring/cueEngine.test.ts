import { describe, it, expect } from 'vitest';
import { CueEngine, type CueInput } from '../../../src/server/monitoring/cueEngine';
import { emptyBriefing } from '../../../src/server/server';
import type { Briefing, Telemetry } from '../../../src/shared/types';

const base: Telemetry = { altFt: 100, hdgDeg: 270, iasKt: 0, vsFpm: 0, gsKt: 0, lat: 0, lon: 0, trackDeg: 270, aglFt: 0, onGround: true, fuelKg: 100_000 };

function run(samples: Partial<Telemetry>[], opts: { briefing?: Partial<Briefing>; controls?: Record<string, string>; selectedAltFt?: number | null } = {}) {
  const e = new CueEngine();
  const briefing = { ...emptyBriefing(), ...opts.briefing };
  const controls: Record<string, string> = { gear: 'DOWN', flaps: '2', landing_lights: 'ON', ...opts.controls };
  const texts: string[] = [];
  const all: ReturnType<CueEngine['update']> = [];
  for (const s of samples) {
    const input: CueInput = { t: { ...base, ...s }, briefing, control: id => controls[id] ?? null, selectedAltFt: opts.selectedAltFt ?? null };
    const out = e.update(input);
    all.push(...out);
    texts.push(...out.map(c => c.text));
  }
  return { texts, all, controls };
}
const roll = (from: number, to: number, step = 5) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ iasKt: from + i * step, gsKt: from + i * step }));

describe('CueEngine takeoff', () => {
  it('calls 100 knots, V1, Rotate, then positive climb with a gear-up prompt', () => {
    const { texts, all } = run([
      {}, ...roll(0, 160),
      { onGround: false, iasKt: 160, vsFpm: 800, aglFt: 50, altFt: 150 },
    ], { briefing: { v1: 140, vr: 145 } });
    expect(texts).toEqual(['100 knots', 'V1', 'Rotate', 'Positive climb']);
    expect(all.at(-1)!.detail).toBe('Gear UP on PF command');
  });
  it('still calls the takeoff after the sim briefly reports airborne while the aircraft loads', () => {
    const { texts } = run([
      { onGround: false, aglFt: 2 }, { onGround: false, aglFt: 1 }, // spawn: settling onto the runway
      {}, {}, ...roll(0, 160),
    ], { briefing: { v1: 140, vr: 145 } });
    expect(texts).toEqual(expect.arrayContaining(['100 knots', 'V1', 'Rotate']));
  });
  it('without V-speeds only calls 100 knots', () => {
    const { texts } = run([{}, ...roll(0, 160)]);
    expect(texts).toEqual(['100 knots']);
  });
  it('a rejected takeoff after 100 kt warns and re-arms', () => {
    const { texts } = run([{}, ...roll(0, 110), ...roll(0, 105).reverse(), ...roll(0, 110)]);
    expect(texts).toEqual(['100 knots', 'Stop - rejected takeoff', '100 knots']);
  });
});

describe('CueEngine climb and descent reminders', () => {
  const air = (altFt: number, vsFpm: number, more: Partial<Telemetry> = {}) => ({ onGround: false, altFt, vsFpm, iasKt: 250, aglFt: altFt, ...more });
  it('transition altitude/level and FL100 lights, only when the lights need changing', () => {
    const { texts } = run([air(5000, 2000), air(6100, 2000), air(9900, 2000), air(10100, 2000), air(14500, -2000), air(13500, -2000), air(10100, -2000), air(9900, -2000)],
      { briefing: { transAltFt: 6000, transLevelFt: 14000 }, controls: { landing_lights: 'OFF' } });
    expect(texts).toEqual(['Positive climb', 'Transition altitude', 'Transition level', 'Passing 10,000']);
  });
  it('1000 to go towards the FCU altitude, once per selection', () => {
    const { texts } = run([air(20000, 2000), air(30000, 2000), air(34100, 2000), air(34500, 2000), air(35000, 0)], { selectedAltFt: 35000 });
    expect(texts).toContain('1000 to go');
    expect(texts.filter(t => t === '1000 to go')).toHaveLength(1);
  });
  /** Steps a CueEngine with a flaps lever the test can move. */
  const flapRun = (briefing: Partial<ReturnType<typeof emptyBriefing>> = { f: 200, s: 230 }) => {
    const flaps = { v: '2' };
    const e = new CueEngine();
    const b = { ...emptyBriefing(), ...briefing };
    const out: string[] = [];
    const step = (t: Partial<Telemetry>) => out.push(...e.update({ t: { ...base, ...t }, briefing: b, control: id => (id === 'flaps' ? flaps.v : id === 'gear' ? 'UP' : null), selectedAltFt: null }).map(c => c.text));
    const takeoff = () => { step({}); for (const s of roll(0, 170)) step(s); };
    return { flaps, out, step, takeoff };
  };
  it('F and S speed reminders in the climb', () => {
    const { flaps, out, step, takeoff } = flapRun();
    takeoff();
    step(air(2000, 1500, { iasKt: 190 }));
    step(air(2500, 1500, { iasKt: 205 }));
    flaps.v = '1';
    step(air(3000, 1500, { iasKt: 235 }));
    expect(out.filter(t => t.endsWith('speed'))).toEqual(['F speed', 'S speed']);
  });
  it('no F/S reminders once clean - e.g. selecting flaps 1 on the approach with a brief climb', () => {
    const { flaps, out, step, takeoff } = flapRun();
    takeoff();
    flaps.v = '0';
    step(air(5000, 1500, { iasKt: 250 }));       // cleaned up without the reminders firing
    step(air(4000, -800, { iasKt: 240 }));       // later: approach
    flaps.v = '1';
    step(air(3990, 200, { iasKt: 235 }));        // level-off bump with flaps 1 above S
    flaps.v = '2';
    step(air(3980, 150, { iasKt: 210 }));        // flaps 2 above F
    expect(out.filter(t => t.endsWith('speed'))).toEqual([]);
  });
  it('a go-around brings the F/S reminders back for the climb-out', () => {
    const { flaps, out, step, takeoff } = flapRun();
    takeoff();
    flaps.v = '0';
    step(air(5000, 1500, { iasKt: 250 }));
    flaps.v = '3';
    for (const agl of [3000, 1500, 900]) step({ onGround: false, altFt: agl + 100, aglFt: agl, vsFpm: -750, iasKt: 150 });
    step({ onGround: false, altFt: 1300, aglFt: 1200, vsFpm: 1500, iasKt: 160 }); // go around
    flaps.v = '2';
    step({ onGround: false, altFt: 2600, aglFt: 2500, vsFpm: 1500, iasKt: 205 });
    expect(out).toContain('Go around');
    expect(out.filter(t => t.endsWith('speed'))).toEqual(['F speed']);
  });
});

describe('CueEngine approach and landing', () => {
  const app = (aglFt: number, more: Partial<Telemetry> = {}) => ({ onGround: false, altFt: aglFt + 100, aglFt, vsFpm: -750, iasKt: 145, gsKt: 145, ...more });
  it('stable gates, minimums, spoilers, 70 knots and the after-landing reminder', () => {
    const { texts, all } = run([
      app(3000), app(1500), app(1010), app(990), app(510), app(490), app(320), app(290), app(210), app(190),
      { onGround: true, iasKt: 140, gsKt: 140, aglFt: 0, vsFpm: 0 },
      { onGround: true, iasKt: 75, gsKt: 75 }, { onGround: true, iasKt: 65, gsKt: 65 },
      { onGround: true, iasKt: 29, gsKt: 29 },
    ], { briefing: { vapp: 145, minimumsFt: 300 }, controls: { flaps: 'FULL', spoilers: 'RET', spoilers_arm: 'ARMED' } });
    expect(texts).toEqual(['1000 - stable', '500 - stable', '100 above', 'Minimum', 'Spoilers', '70 knots', 'Runway vacated? After-landing flow']);
    expect(all.at(-1)!.detail).toBe('ground spoilers disarm, flaps up');
  });
  it('flags an unstable gate with reasons', () => {
    const { all } = run([app(3000), app(1500, { iasKt: 165, vsFpm: -1400 }), app(990, { iasKt: 165, vsFpm: -1400 })],
      { briefing: { vapp: 145 }, controls: { gear: 'UP', flaps: '2', spoilers: '1' } });
    const gate = all.find(c => c.text.startsWith('1000'))!;
    expect(gate.kind).toBe('warn');
    expect(gate.detail).toBe('gear not down, flaps 2, sink 1400 fpm, speed +20, speedbrake out');
  });
  it('a go-around re-arms gates and positive climb', () => {
    const { texts } = run([app(3000), app(1500), app(990), app(800), app(1100, { vsFpm: 1500 }), app(1300, { vsFpm: 1500 }), app(2000), app(990)],
      { controls: { flaps: '3', spoilers: 'RET' } });
    expect(texts).toEqual(['1000 - stable', 'Go around', 'Positive climb', '1000 - stable']);
  });
});
