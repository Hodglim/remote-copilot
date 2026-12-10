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
