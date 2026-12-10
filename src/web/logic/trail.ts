export interface TrailPoint { lat: number; lon: number; t: number }

const MIN_SPACING_M = 50;
/** A bigger jump than this between samples is a teleport/new flight/menu (0,0), not flight: start over. */
const MAX_JUMP_M = 20_000;

function haversineM(a: TrailPoint, b: TrailPoint): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Append p (unless within 50 m of the last point) and drop points older than p.t - maxAgeMs.
 * A jump of more than 20 km from the last point discards the old trail so no false straight line is drawn.
 */
export function pushTrail(trail: TrailPoint[], p: TrailPoint, maxAgeMs = 600_000): TrailPoint[] {
  const cutoff = p.t - maxAgeMs;
  const kept = trail.filter((q) => q.t >= cutoff);
  const last = kept[kept.length - 1];
  if (last) {
    const d = haversineM(last, p);
    if (d < MIN_SPACING_M) return kept;
    if (d > MAX_JUMP_M) return [p];
  }
  return [...kept, p];
}
