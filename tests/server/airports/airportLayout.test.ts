import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AirportLayouts, overpassQuery, parseOverpass, validIcao } from '../../../src/server/airports/airportLayout';

const g = (...pts: [number, number][]) => pts.map(([lat, lon]) => ({ lat, lon }));
const sample = {
  elements: [
    { type: 'way', id: 1, tags: { aeroway: 'runway', ref: '09L/27R', width: '50' }, geometry: g([51.4775, -0.4850], [51.4775, -0.4330]) },
    { type: 'way', id: 2, tags: { aeroway: 'taxiway', ref: 'A' }, geometry: g([51.4760, -0.4800], [51.4760, -0.4700]) },
    { type: 'way', id: 3, tags: { aeroway: 'taxiway' }, geometry: g([51.4750, -0.4800], [51.4740, -0.4790]) },
    { type: 'way', id: 4, tags: { aeroway: 'taxilane', ref: 'TL1' }, geometry: g([51.4720, -0.4600], [51.4721, -0.4590]) },
    { type: 'way', id: 5, tags: { aeroway: 'apron' }, geometry: g([51.47, -0.46], [51.47, -0.45], [51.471, -0.45], [51.47, -0.46]) },
    { type: 'node', id: 6, lat: 51.4705, lon: -0.4555, tags: { aeroway: 'parking_position', ref: '501' } },
    { type: 'node', id: 7, lat: 51.4706, lon: -0.4556, tags: { aeroway: 'gate', ref: 'B32' } },
    { type: 'node', id: 8, lat: 51.4707, lon: -0.4557, tags: { aeroway: 'parking_position' } }, // no ref: skipped
    { type: 'way', id: 9, tags: { aeroway: 'taxiway' } }, // no geometry: skipped
  ],
};

describe('airport layout from OpenStreetMap', () => {
  it('validates ICAO codes before they reach the query', () => {
    expect(validIcao('egll')).toBe('EGLL');
    for (const bad of ['EGL', 'EGLLX', 'EG"L', '', 'EG L']) expect(validIcao(bad)).toBeNull();
  });

  it('builds an Overpass query for the aerodrome tagged with the ICAO code', () => {
    const q = overpassQuery('EGLL');
    expect(q).toContain('["icao"="EGLL"]');
    expect(q).toContain('map_to_area');
    expect(q).toContain('out geom');
  });

  it('parses runways, taxiways (incl. taxilanes), aprons and named stands', () => {
    const l = parseOverpass(sample, 'EGLL');
    expect(l.icao).toBe('EGLL');
    expect(l.runways).toEqual([{ ref: '09L/27R', widthM: 50, line: [[51.4775, -0.485], [51.4775, -0.433]] }]);
    expect(l.taxiways.map(t => t.ref)).toEqual(['A', null, 'TL1']);
    expect(l.aprons).toHaveLength(1);
    expect(l.stands).toEqual([{ ref: '501', lat: 51.4705, lon: -0.4555 }, { ref: 'B32', lat: 51.4706, lon: -0.4556 }]);
  });

  it('fetches once, then serves from the memory and disk cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rc-airports-'));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(sample), { status: 200 }));
    const a = new AirportLayouts({ cacheDir: dir, fetchFn: fetchFn as unknown as typeof fetch });
    expect((await a.get('EGLL')).runways).toHaveLength(1);
    await a.get('egll');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, 'EGLL.json'))).toBe(true);
    const b = new AirportLayouts({ cacheDir: dir, fetchFn: fetchFn as unknown as typeof fetch }); // e.g. after a restart
    expect((await b.get('EGLL')).taxiways).toHaveLength(3);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('reports an airport with no OpenStreetMap data, and does not cache failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rc-airports-'));
    const empty = vi.fn(async () => new Response(JSON.stringify({ elements: [] }), { status: 200 }));
    const a = new AirportLayouts({ cacheDir: dir, fetchFn: empty as unknown as typeof fetch });
    await expect(a.get('ZZZZ')).rejects.toThrow(/No airport layout/);
    const busy = vi.fn(async () => new Response('rate limited', { status: 429 }));
    const b = new AirportLayouts({ cacheDir: dir, fetchFn: busy as unknown as typeof fetch });
    await expect(b.get('EGLL')).rejects.toThrow(/busy|HTTP 429/);
    expect(existsSync(join(dir, 'EGLL.json'))).toBe(false);
    await expect(b.get('EG"L')).rejects.toThrow(/Invalid/);
  });
});
