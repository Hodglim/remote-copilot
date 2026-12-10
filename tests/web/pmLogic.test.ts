import { describe, it, expect } from 'vitest';
import { flapStatus } from '../../src/web/logic/flapHelper';
import { formatMass, fuelStatus } from '../../src/web/logic/fuelPlan';
import type { ControlDef, FlightPlan } from '../../src/shared/types';

const flaps: ControlDef = {
  id: 'flaps', label: 'Flaps', group: 'G', kind: 'lever', display: 'switch', capability: 'full', verified: true,
  positions: ['0', '1', '2', '3', 'FULL'].map(v => ({ value: v, label: v, settable: true })),
};
const limits = { vfe: { '1': 263, '2': 220, '3': 196, FULL: 182 } };

describe('flapStatus', () => {
  it('clean: shows the next step limit', () => {
    expect(flapStatus(250, flaps, '0', limits)).toMatchObject({ vfe: null, next: { value: '1', vfe: 263 }, state: 'none' });
  });
  it('margin, near and over', () => {
    expect(flapStatus(200, flaps, '2', limits)).toMatchObject({ vfe: 220, marginKt: 20, state: 'ok', next: { value: '3' } });
    expect(flapStatus(212, flaps, '2', limits).state).toBe('near');
    expect(flapStatus(225, flaps, '2', limits)).toMatchObject({ marginKt: -5, state: 'over' });
    expect(flapStatus(150, flaps, 'FULL', limits).next).toBeNull();
  });
  it('nothing without limits or a known position', () => {
    expect(flapStatus(200, flaps, '2', undefined).state).toBe('none');
    expect(flapStatus(200, flaps, null, limits).state).toBe('none');
  });
});

const plan = {
  units: 'kg',
  fuel: { block: 101_000, takeoff: 100_000, landing: 10_000, reserve: 4_000, alternate: 3_000 },
  fuelProfile: [
    { ident: 'A', lat: 0, lon: 0, distNm: 0, fuelKg: 100_000 },
    { ident: 'B', lat: 0, lon: 10, distNm: 600, fuelKg: 40_000 },
    { ident: 'C', lat: 0, lon: 15, distNm: 900, fuelKg: 10_000 },
  ],
} as unknown as FlightPlan;
const at = (lon: number, fuelKg: number, lat = 0) => ({ altFt: 0, hdgDeg: 0, iasKt: 0, vsFpm: 0, gsKt: 0, lat, lon, trackDeg: 0, fuelKg });

describe('fuelStatus', () => {
  it('interpolates planned fuel by distance along the route', () => {
    const s = fuelStatus(plan, at(5, 70_000))!;
    expect(s.planKg).toBeCloseTo(70_000, -2);
    expect(s.deltaKg).toBeCloseTo(0, -2);
    expect(s.state).toBe('ok');
  });
  it('low when well below plan; critical when projected landing fuel is under reserve + alternate', () => {
    expect(fuelStatus(plan, at(5, 67_000))!.state).toBe('low');
    const c = fuelStatus(plan, at(12.5, 21_000))!;
    expect(c.efobKg).toBeCloseTo(6_000, -2);
    expect(c.minLandingKg).toBe(7_000);
    expect(c.state).toBe('critical');
  });
  it('null when off the route, without fuel data, or without a fuel profile', () => {
    expect(fuelStatus(plan, at(5, 70_000, 5))).toBeNull();
    expect(fuelStatus(plan, { ...at(5, 1), fuelKg: undefined })).toBeNull();
    expect(fuelStatus({ ...plan, fuelProfile: [] }, at(5, 1))).toBeNull();
  });
  it('formats in plan units', () => {
    expect(formatMass(102_400, 'kg')).toBe('102.4 t');
    expect(formatMass(-1_700, 'kg', true)).toBe('-1.7 t');
    expect(formatMass(1_000, 'kg', true)).toBe('+1.0 t');
    expect(formatMass(100_000, 'lb')).toBe('220.5k lb');
  });
});
