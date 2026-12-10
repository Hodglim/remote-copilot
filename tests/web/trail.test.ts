import { describe, it, expect } from 'vitest';
import { pushTrail, type TrailPoint } from '../../src/web/logic/trail';

describe('pushTrail', () => {
  it('appends a point to an empty trail', () => {
    expect(pushTrail([], { lat: 51, lon: 0, t: 1000 })).toEqual([{ lat: 51, lon: 0, t: 1000 }]);
  });

  it('drops points older than 10 min', () => {
    const trail: TrailPoint[] = [
      { lat: 51.0, lon: 0, t: 0 },
      { lat: 51.1, lon: 0, t: 300_000 },
    ];
    const out = pushTrail(trail, { lat: 51.2, lon: 0, t: 700_000 });
    expect(out.map((p) => p.t)).toEqual([300_000, 700_000]);
  });

  it('skips near-duplicate point', () => {
    const trail: TrailPoint[] = [{ lat: 51, lon: 0, t: 0 }];
    // ~11 m north
    expect(pushTrail(trail, { lat: 51.0001, lon: 0, t: 1000 })).toEqual(trail);
    // ~111 m north: kept
    expect(pushTrail(trail, { lat: 51.001, lon: 0, t: 1000 })).toHaveLength(2);
  });
  it('starts a new trail when the aircraft jumps more than 20 km (teleport, new flight, menu 0,0)', () => {
    const trail: TrailPoint[] = [{ lat: 51, lon: 0, t: 0 }, { lat: 51.01, lon: 0, t: 1000 }];
    // ~22 km north of the last point: reset
    expect(pushTrail(trail, { lat: 51.21, lon: 0, t: 2000 })).toEqual([{ lat: 51.21, lon: 0, t: 2000 }]);
    // to the main-menu 0,0: reset
    expect(pushTrail(trail, { lat: 0, lon: 0, t: 2000 })).toEqual([{ lat: 0, lon: 0, t: 2000 }]);
    // ~19 km: still the same trail
    expect(pushTrail(trail, { lat: 51.18, lon: 0, t: 2000 })).toHaveLength(3);
  });
});
