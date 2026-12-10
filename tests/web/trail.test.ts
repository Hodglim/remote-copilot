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
});
