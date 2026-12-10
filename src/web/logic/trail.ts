export interface TrailPoint { lat: number; lon: number; t: number }

const MIN_SPACING_M = 50;

function haversineM(a: TrailPoint, b: TrailPoint): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Append p (unless within 50 m of the last point) and drop points older than p.t - maxAgeMs. */
export function pushTrail(trail: TrailPoint[], p: TrailPoint, maxAgeMs = 600_000): TrailPoint[] {
  const cutoff = p.t - maxAgeMs;
  const kept = trail.filter((q) => q.t >= cutoff);
  const last = kept[kept.length - 1];
  if (last && haversineM(last, p) < MIN_SPACING_M) return kept;
  return [...kept, p];
}
