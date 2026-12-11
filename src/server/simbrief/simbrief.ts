import type { FlightPlan, FuelPoint, Point, Route } from '../../shared/types';
import { distanceNm } from '../../shared/geo';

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
  return { origin, destination, fixes, fetchedAt: now.toISOString(), plan: parsePlan(json, origin, destination, raw) };
}

const LB_TO_KG = 0.45359237;
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const rec = (o: Rec, k: string): Rec => (isRec(o[k]) ? (o[k] as Rec) : {});

/** Takeoff V-speeds for the planned runway from the OFP's TLR section, if SimBrief made one. */
function tlrSpeeds(json: Rec, runway: string | null): FlightPlan['vspeeds'] {
  const takeoff = rec(rec(json, 'tlr'), 'takeoff');
  const rwys = Array.isArray(takeoff.runway) ? takeoff.runway : isRec(takeoff.runway) ? [takeoff.runway] : [];
  const planned = str(rec(takeoff, 'conditions').planned_runway) ?? runway;
  const r = rwys.find((x): x is Rec => isRec(x) && str(x.identifier) === planned);
  if (!r) return null;
  const v = { v1: num(r.speeds_v1), vr: num(r.speeds_vr), v2: num(r.speeds_v2), flaps: str(r.flap_setting) };
  return v.v1 === null && v.vr === null && v.v2 === null ? null : v;
}

/** Everything beyond the route line. Lenient: a missing field is null, never an error. */
export function parsePlan(json: Rec, origin: Point, destination: Point, rawFixes: unknown[]): FlightPlan {
  const units: 'kg' | 'lb' = str(rec(json, 'params').units)?.toLowerCase().startsWith('lb') ? 'lb' : 'kg';
  const toKg = (v: unknown) => { const n = num(v); return n === null ? null : units === 'lb' ? n * LB_TO_KG : n; };
  const general = rec(json, 'general'), o = rec(json, 'origin'), d = rec(json, 'destination');
  const fuel = rec(json, 'fuel'), weights = rec(json, 'weights'), wx = rec(json, 'weather'), atc = rec(json, 'atc');
  const callsign = str(atc.callsign) ?? (str(general.icao_airline) && str(general.flight_number)
    ? `${str(general.icao_airline)}${str(general.flight_number)}` : null);
  const f = {
    block: toKg(fuel.plan_ramp), takeoff: toKg(fuel.plan_takeoff), landing: toKg(fuel.plan_landing),
    reserve: toKg(fuel.reserve), alternate: toKg(fuel.alternate_burn),
  };

  // Planned fuel along the route: origin (take-off fuel), every navlog fix with fuel_plan_onboard, destination.
  const profile: FuelPoint[] = [];
  const push = (p: Point, fuelKg: number | null) => {
    const prev = profile.at(-1);
    const distNm = prev ? prev.distNm + distanceNm(prev, p) : 0;
    if (fuelKg !== null) profile.push({ ...p, distNm, fuelKg });
    else if (prev) profile.push({ ...p, distNm, fuelKg: prev.fuelKg }); // keeps distances right; replaced below if possible
  };
  let toc: Point | null = null, tod: Point | null = null;
  if (f.takeoff !== null) push(origin, f.takeoff);
  for (const fx of rawFixes) {
    if (!isRec(fx)) continue;
    const p = toPoint(fx, fx.ident);
    if (!p) continue;
    if (p.ident === 'TOC') toc = p;
    if (p.ident === 'TOD') tod = p;
    if (p.ident === origin.ident || p.ident === destination.ident || profile.length === 0) continue;
    const fk = toKg(fx.fuel_plan_onboard);
    if (fk !== null) push(p, fk);
  }
  if (profile.length > 0 && f.landing !== null) push(destination, f.landing);

  return {
    callsign,
    cruiseAltFt: num(general.initial_altitude),
    originRunway: str(o.plan_rwy), destRunway: str(d.plan_rwy),
    alternate: str(rec({ a: Array.isArray(json.alternate) ? json.alternate[0] : json.alternate }, 'a').icao_code),
    originElevFt: num(o.elevation), destElevFt: num(d.elevation),
    transAltFt: num(o.trans_alt), transLevelFt: num(d.trans_level),
    units,
    weights: { zfw: toKg(weights.est_zfw), tow: toKg(weights.est_tow), ldw: toKg(weights.est_ldw) },
    fuel: f,
    fuelProfile: profile.length >= 2 ? profile : [],
    toc, tod,
    weather: {
      originMetar: str(wx.orig_metar), destMetar: str(wx.dest_metar),
      originTaf: str(wx.orig_taf), destTaf: str(wx.dest_taf),
    },
    vspeeds: tlrSpeeds(json, str(o.plan_rwy)),
  };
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
