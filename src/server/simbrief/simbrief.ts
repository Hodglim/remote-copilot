import type { Point, Route } from '../../shared/types';

export class SimbriefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimbriefError';
  }
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function toPoint(o: unknown, ident: unknown): Point | null {
  if (!isRec(o) || typeof ident !== 'string' || ident === '') return null;
  const latRaw = o.pos_lat, lonRaw = o.pos_long;
  if (latRaw === '' || lonRaw === '' || latRaw == null || lonRaw == null) return null;
  const lat = Number(latRaw), lon = Number(lonRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { ident, lat, lon };
}

function airport(json: Rec, key: 'origin' | 'destination'): Point {
  const a = json[key];
  const p = isRec(a) ? toPoint(a, a.icao_code) : null;
  if (!p) throw new SimbriefError(`SimBrief flight plan has no valid ${key}`);
  return p;
}

export function parseOfp(json: unknown, now: Date = new Date()): Route {
  if (!isRec(json)) throw new SimbriefError('SimBrief returned an unexpected response');
  const origin = airport(json, 'origin');
  const destination = airport(json, 'destination');
  const navlog = json.navlog;
  if (!isRec(navlog) || navlog.fix == null) {
    throw new SimbriefError('SimBrief flight plan has no navlog');
  }
  const raw = Array.isArray(navlog.fix) ? navlog.fix : [navlog.fix];
  const fixes: Point[] = [];
  for (const f of raw) {
    const p = isRec(f) ? toPoint(f, f.ident) : null;
    if (!p || p.ident === origin.ident || p.ident === destination.ident) continue;
    fixes.push(p);
  }
  return { origin, destination, fixes, fetchedAt: now.toISOString() };
}

export async function fetchRoute(
  username: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<Route> {
  if (!username) throw new SimbriefError('SimBrief username not set in config/local.yaml');
  const url = `https://www.simbrief.com/api/xml.fetcher.php?username=${encodeURIComponent(username)}&json=1`;
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new SimbriefError('Could not reach SimBrief');
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    if (!res.ok) throw new SimbriefError(`SimBrief returned HTTP ${res.status}`);
    throw new SimbriefError('SimBrief returned an unexpected response');
  }
  if (!res.ok) {
    const status = isRec(body) && isRec(body.fetch) ? body.fetch.status : undefined;
    throw new SimbriefError(typeof status === 'string' && status ? status : `SimBrief returned HTTP ${res.status}`);
  }
  if (isRec(body) && isRec(body.fetch) && typeof body.fetch.status === 'string' && body.fetch.status !== 'Success') {
    throw new SimbriefError(body.fetch.status);
  }
  return parseOfp(body);
}
