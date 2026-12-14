import { describe, it, expect } from 'vitest';
import { FlightRecorder } from '../../../src/server/monitoring/flightRecorder';
import type { Telemetry } from '../../../src/shared/types';

const base: Telemetry = { altFt: 100, hdgDeg: 0, iasKt: 0, vsFpm: 0, gsKt: 0, lat: 0, lon: 0, trackDeg: 0, aglFt: 0, onGround: true, fuelKg: 100_000, gForce: 1 };
const ctx = () => ({ origin: 'EGLL', destination: 'OMDB', plan: { units: 'kg', fuel: { landing: 15_000 } } as never });

function make() {
  const r = new FlightRecorder(ctx);
  const ctl: Record<string, string> = { beacon: 'ON', flaps: '2' };
  let now = 0;
  const step = (t: Partial<Telemetry>, dt = 1000, c: Record<string, string> = {}) => {
    Object.assign(ctl, c);
    now += dt;
    return r.update({ t: { ...base, ...t }, nowMs: now, control: id => ctl[id] ?? null, limits: { vfe: { '2': 220, '3': 196 } } });
  };
  return { r, step };
}

describe('FlightRecorder', () => {
  it('records a whole flight', () => {
    const { r, step } = make();
    step({});
    expect(r.current()).toBeNull();
    expect(step({ gsKt: 10 })).toBe(true);
    expect(r.current()).toMatchObject({ status: 'taxi', origin: 'EGLL', blockOffAt: 2000 });
    step({ onGround: false, altFt: 200, gsKt: 160, iasKt: 160, fuelKg: 99_000 });
    expect(r.current()).toMatchObject({ status: 'airborne', takeoffAt: 3000, takeoffFuelKg: 99_000 });
    step({ onGround: false, altFt: 35_000, gsKt: 480, iasKt: 280, lon: 8 }, 3_600_000, { flaps: '0' });
    step({ onGround: false, altFt: 2000, iasKt: 230, gsKt: 230 }, 1000, { flaps: '2' }); // over VFE 220
    step({ onGround: false, altFt: 1500, iasKt: 235, gsKt: 235 });
    step({ onGround: false, altFt: 1000, iasKt: 200, gsKt: 200 });
    step({ onGround: false, altFt: 400, iasKt: 205, gsKt: 205 }, 1000, { flaps: '3' }); // over VFE 196 again
    r.noteCue({ kind: 'ok', text: '1000 - stable' });
    r.noteCue({ kind: 'warn', text: '500 - not stable', detail: 'speed +12' });
    r.noteCue({ kind: 'call', text: 'Minimum' });
    step({ onGround: false, altFt: 110, aglFt: 10, iasKt: 142, gsKt: 142, vsFpm: -180 });
    step({ onGround: true, iasKt: 140, gsKt: 140, gForce: 1.18, fuelKg: 16_000 });
    step({ onGround: true, iasKt: 120, gsKt: 120, gForce: 1.25 }, 500);
    step({ onGround: true, iasKt: 100, gsKt: 100, gForce: 1.4 }, 5000); // after the touchdown window
    step({ gsKt: 0 });
    expect(r.current()!.status).toBe('landed');
    expect(step({ gsKt: 0 }, 1000, { beacon: 'OFF' })).toBe(true);
    const d = r.current()!;
    expect(d).toMatchObject({
      status: 'complete', landingFuelKg: 16_000, plannedLandingFuelKg: 15_000, maxAltFt: 35_000,
      touchdown: { vsFpm: -180, g: 1.25, iasKt: 142, bounces: 0 },
      gates: [{ ft: 1000, stable: true }, { ft: 500, stable: false, detail: 'speed +12' }],
      flapOverspeeds: 2, maxFlapOverKt: 15, callouts: 1,
    });
    expect(d.airDistanceNm).toBeGreaterThan(470);
    expect(d.blockOnAt).not.toBeNull();
  });
  it('counts a bounce, and treats a long airborne spell after touchdown as a touch-and-go', () => {
    const { r, step } = make();
    step({}); step({ gsKt: 10 }); step({ onGround: false, altFt: 500, gsKt: 150 });
    step({ onGround: false, altFt: 110, vsFpm: -400, iasKt: 140, gsKt: 140 });
    step({ onGround: true, iasKt: 140 });
    step({ onGround: false, altFt: 105, iasKt: 138, gsKt: 138 });
    step({ onGround: true, iasKt: 135, gsKt: 135 });
    expect(r.current()!.touchdown).toMatchObject({ vsFpm: -400, bounces: 1 });
    step({ onGround: false, altFt: 300, iasKt: 150, gsKt: 150 }, 1000);
    step({ onGround: false, altFt: 1500, iasKt: 160, gsKt: 160 }, 20_000);
    expect(r.current()).toMatchObject({ status: 'airborne', touchdown: null });
  });
  it('a sim loaded in flight starts the debrief airborne; reset drops unfinished flights only', () => {
    const { r, step } = make();
    step({ onGround: false, altFt: 30_000 }); step({ onGround: false, altFt: 30_000 });
    expect(r.current()).toMatchObject({ status: 'airborne', blockOffAt: null });
    r.reset();
    expect(r.current()).toBeNull();
  });
  it('rejected takeoff is noted from the cue', () => {
    const { r, step } = make();
    step({}); step({ gsKt: 10 });
    r.noteCue({ kind: 'warn', text: 'Stop - rejected takeoff' });
    expect(r.current()!.rejectedTakeoff).toBe(true);
  });
});
