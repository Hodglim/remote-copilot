import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AirportLayout, LatLonPair } from '../../shared/types';

/**
 * Airport ground layouts (runways, taxiways, aprons, stands) from OpenStreetMap via the public Overpass API.
 * OSM data is © OpenStreetMap contributors, ODbL - the map already shows that attribution.
 * Cached in memory and on disk so each airport is downloaded once (Overpass is a shared, rate-limited service).
 */

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'RemoteCopilot/1.0 (flight-sim dashboard)';
/** Re-fetch a cached airport after this long (layouts rarely change). */
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export class AirportLayoutError extends Error {
  constructor(message: string) { super(message); this.name = 'AirportLayoutError'; }
}

/** Upper-cased ICAO code, or null if it isn't four letters/digits (it goes into a query and a file name). */
export function validIcao(icao: string): string | null {
  const s = icao.trim().toUpperCase();
  return /^[A-Z0-9]{4}$/.test(s) ? s : null;
}

/** The aerodrome tagged with this ICAO code, and the ground features inside it. */
export function overpassQuery(icao: string): string {
  return `[out:json][timeout:90];
(way["aeroway"="aerodrome"]["icao"="${icao}"];relation["aeroway"="aerodrome"]["icao"="${icao}"];)->.ap;
.ap map_to_area->.a;
(way(area.a)["aeroway"~"^(runway|taxiway|taxilane|apron)$"];node(area.a)["aeroway"~"^(parking_position|gate)$"];);
out geom;`;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function line(geometry: unknown): LatLonPair[] | null {
  if (!Array.isArray(geometry)) return null;
  const pts: LatLonPair[] = [];
  for (const p of geometry) {
    if (isRec(p) && typeof p.lat === 'number' && typeof p.lon === 'number') pts.push([p.lat, p.lon]);
  }
  return pts.length >= 2 ? pts : null;
}

export function parseOverpass(json: unknown, icao: string): AirportLayout {
  const layout: AirportLayout = { icao, runways: [], taxiways: [], aprons: [], stands: [] };
  const elements = isRec(json) && Array.isArray(json.elements) ? json.elements : [];
  for (const el of elements) {
    if (!isRec(el) || !isRec(el.tags)) continue;
    const kind = el.tags.aeroway, ref = str(el.tags.ref);
    if (el.type === 'node') {
      if ((kind === 'parking_position' || kind === 'gate') && ref && typeof el.lat === 'number' && typeof el.lon === 'number') {
        layout.stands.push({ ref, lat: el.lat, lon: el.lon });
      }
      continue;
    }
    const pts = line(el.geometry);
    if (!pts) continue;
    if (kind === 'runway') {
      const w = Number(str(el.tags.width));
      layout.runways.push({ ref, widthM: Number.isFinite(w) && w > 0 ? w : null, line: pts });
    } else if (kind === 'taxiway' || kind === 'taxilane') layout.taxiways.push({ ref, line: pts });
    else if (kind === 'apron') layout.aprons.push(pts);
  }
  return layout;
}

export interface AirportLayoutsOptions { cacheDir: string; fetchFn?: typeof fetch }

export class AirportLayouts {
  private readonly memory = new Map<string, AirportLayout>();
  private readonly inflight = new Map<string, Promise<AirportLayout>>();
  private readonly fetchFn: typeof fetch;

  constructor(private readonly opts: AirportLayoutsOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  get(icaoIn: string): Promise<AirportLayout> {
    const icao = validIcao(icaoIn);
    if (!icao) return Promise.reject(new AirportLayoutError(`Invalid ICAO code "${icaoIn}"`));
    const hit = this.memory.get(icao) ?? this.fromDisk(icao);
    if (hit) { this.memory.set(icao, hit); return Promise.resolve(hit); }
    let p = this.inflight.get(icao);
    if (!p) {
      p = this.download(icao).finally(() => this.inflight.delete(icao));
      this.inflight.set(icao, p);
    }
    return p;
  }

  private file(icao: string): string { return join(this.opts.cacheDir, `${icao}.json`); }

  private fromDisk(icao: string): AirportLayout | null {
    const f = this.file(icao);
    try {
      if (!existsSync(f) || Date.now() - statSync(f).mtimeMs > MAX_AGE_MS) return null;
      return JSON.parse(readFileSync(f, 'utf8')) as AirportLayout;
    } catch { return null; }
  }

  private async download(icao: string): Promise<AirportLayout> {
    let res: Response;
    try {
      res = await this.fetchFn(OVERPASS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ data: overpassQuery(icao) }).toString(),
        signal: AbortSignal.timeout(100_000), // busy Overpass can take 30 s+ for a big airport
      });
    } catch {
      throw new AirportLayoutError('Could not reach OpenStreetMap (Overpass), or it timed out - try again later');
    }
    if (res.status === 429 || res.status === 504) throw new AirportLayoutError(`OpenStreetMap is busy (HTTP ${res.status}) - try again in a minute`);
    if (!res.ok) throw new AirportLayoutError(`OpenStreetMap returned HTTP ${res.status}`);
    let json: unknown;
    try { json = await res.json(); } catch { throw new AirportLayoutError('OpenStreetMap returned an unexpected response'); }
    const layout = parseOverpass(json, icao);
    if (layout.runways.length === 0 && layout.taxiways.length === 0) {
      throw new AirportLayoutError(`No airport layout in OpenStreetMap for ${icao}`);
    }
    this.memory.set(icao, layout);
    try {
      mkdirSync(this.opts.cacheDir, { recursive: true });
      writeFileSync(this.file(icao), JSON.stringify(layout));
    } catch { /* cache is best-effort */ }
    return layout;
  }
}
