/** Small flat-earth helpers: good to well under 1% over the distances used here. */
export interface LatLon { lat: number; lon: number }

const R_NM = 3440.065;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in nautical miles (haversine). */
export function distanceNm(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Projects `p` onto the polyline `pts` (with cumulative distances `dist`) and returns the distance along it
 * plus how far off the line it is. Segments are treated as flat in a local frame around each segment.
 */
export function alongTrack(p: LatLon, pts: LatLon[], dist: number[]): { alongNm: number; offNm: number } | null {
  if (pts.length < 2) return null;
  let best: { alongNm: number; offNm: number } | null = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const k = Math.cos(rad((a.lat + b.lat) / 2)) * 60;
    const bx = (b.lon - a.lon) * k, by = (b.lat - a.lat) * 60;
    const px = (p.lon - a.lon) * k, py = (p.lat - a.lat) * 60;
    const len2 = bx * bx + by * by;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
    const off = Math.hypot(px - t * bx, py - t * by);
    if (!best || off < best.offNm) best = { alongNm: dist[i]! + t * (dist[i + 1]! - dist[i]!), offNm: off };
  }
  return best;
}
