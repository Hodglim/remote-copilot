import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseOfp, fetchRoute, SimbriefError } from '../../../src/server/simbrief/simbrief';

const fixture = JSON.parse(readFileSync('tests/fixtures/simbrief-ofp.json', 'utf8'));
const resp = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('simbrief', () => {
  it('parses fixture', () => {
    const now = new Date('2026-12-10T10:00:00Z');
    const r = parseOfp(fixture, now);
    expect(r.origin).toEqual({ ident: 'EGLL', lat: 51.4775, lon: -0.461389 });
    expect(r.destination.ident).toBe('OMDB');
    expect(r.fixes.map((f) => f.ident)).toEqual(['MODMI', 'LAM', 'KOK', 'MOLIX', 'TIGER', 'ULPAS']);
    expect(typeof r.fixes[0]!.lat).toBe('number');
    expect(r.fixes[1]!.lon).toBeCloseTo(0.151667);
    expect(r.fetchedAt).toBe(now.toISOString());
  });
  it('handles a single fix object and skips bad fixes', () => {
    const j = structuredClone(fixture);
    j.navlog.fix = { ident: 'ABC', pos_lat: '1.5', pos_long: '2.5' };
    expect(parseOfp(j).fixes).toEqual([{ ident: 'ABC', lat: 1.5, lon: 2.5 }]);
    j.navlog.fix = [{ ident: 'BAD', pos_lat: 'x', pos_long: '' }, { ident: 'OK', pos_lat: '1', pos_long: '2' }];
    expect(parseOfp(j).fixes.map((f: { ident: string }) => f.ident)).toEqual(['OK']);
  });
  it('bad origin coordinates throw', () => {
    const j = structuredClone(fixture);
    j.origin.pos_lat = 'nope';
    expect(() => parseOfp(j)).toThrow(SimbriefError);
  });
  it('missing navlog throws SimbriefError', () => {
    const j = structuredClone(fixture);
    delete j.navlog;
    expect(() => parseOfp(j)).toThrow(SimbriefError);
    expect(() => parseOfp(null)).toThrow(SimbriefError);
  });
  it('fetchRoute returns a route and encodes the username', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(fixture)); }) as unknown as typeof fetch;
    const r = await fetchRoute('a b', f);
    expect(url).toBe('https://www.simbrief.com/api/xml.fetcher.php?username=a%20b&json=1');
    expect(r.origin.ident).toBe('EGLL');
  });
  it('unknown user surfaces SimBrief status text', async () => {
    const p = fetchRoute('nobody', resp({ fetch: { status: 'Error: Unknown UserID' } }, 400));
    await expect(p).rejects.toThrow(/Unknown UserID/);
    await expect(p).rejects.toBeInstanceOf(SimbriefError);
  });
  it('HTTP failure with unparseable body gives generic message', async () => {
    const f = (async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch;
    await expect(fetchRoute('x', f)).rejects.toThrow('SimBrief returned HTTP 502');
  });
  it('null username throws', async () => {
    await expect(fetchRoute(null, resp({}))).rejects.toThrow('SimBrief username not set in config/local.yaml');
  });
  it('network failure throws SimbriefError "Could not reach SimBrief"', async () => {
    const f = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const p = fetchRoute('x', f);
    await expect(p).rejects.toThrow('Could not reach SimBrief');
    await expect(p).rejects.toBeInstanceOf(SimbriefError);
  });
});

describe('simbrief flight plan extras', () => {
  const full = JSON.parse(readFileSync('tests/fixtures/simbrief-ofp-full.json', 'utf8'));
  it('parses weights, fuel, weather, TOC/TOD and TLR speeds for the planned runway', () => {
    const p = parseOfp(full).plan!;
    expect(p.callsign).toBe('BAW107');
    expect(p.cruiseAltFt).toBe(36000);
    expect(p.originRunway).toBe('27R');
    expect(p.transAltFt).toBe(6000);
    expect(p.transLevelFt).toBe(14000);
    expect(p.units).toBe('kg');
    expect(p.fuel).toEqual({ block: 120500, takeoff: 119800, landing: 14200, reserve: 4300, alternate: 3900 });
    expect(p.weights.tow).toBe(469800);
    expect(p.toc?.ident).toBe('TOC');
    expect(p.tod?.lat).toBe(28);
    expect(p.weather.destMetar).toContain('OMDB');
    expect(p.weather.originTaf).toBeNull();
    expect(p.vspeeds).toEqual({ v1: 143, vr: 148, v2: 153, flaps: 'CONF 2' });
  });
  it('builds a fuel profile from take-off fuel to landing fuel with growing distance', () => {
    const prof = parseOfp(full).plan!.fuelProfile;
    expect(prof[0]).toMatchObject({ ident: 'EGLL', distNm: 0, fuelKg: 119800 });
    expect(prof.at(-1)).toMatchObject({ ident: 'OMDB', fuelKg: 14200 });
    expect(prof.at(-1)!.distNm).toBeGreaterThan(2500);
    for (let i = 1; i < prof.length; i++) expect(prof[i]!.distNm).toBeGreaterThanOrEqual(prof[i - 1]!.distNm);
  });
  it('reads the alternate airport (single, or the first of several)', () => {
    expect(parseOfp(full).plan!.alternate).toBeNull(); // fixture plans no alternate
    const j = structuredClone(full);
    j.alternate = { icao_code: 'OMAA' };
    expect(parseOfp(j).plan!.alternate).toBe('OMAA');
    j.alternate = [{ icao_code: 'OMSJ' }, { icao_code: 'OMAA' }];
    expect(parseOfp(j).plan!.alternate).toBe('OMSJ');
  });
  it('converts pounds to kg', () => {
    const j = structuredClone(full);
    j.params.units = 'lbs';
    expect(parseOfp(j).plan!.fuel.takeoff).toBeCloseTo(119800 * 0.45359237);
    expect(parseOfp(j).plan!.units).toBe('lb');
  });
  it('a minimal OFP still parses with empty extras', () => {
    const p = parseOfp(fixture).plan!;
    expect(p.fuelProfile).toEqual([]);
    expect(p.vspeeds).toBeNull();
    expect(p.callsign).toBe('BAW107'); // airline + flight number fallback
  });
});
