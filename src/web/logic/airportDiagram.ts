import type { AirportLayout, LatLonPair } from '../../shared/types';
import { distanceNm } from '../../shared/geo';

export interface MapLabel { text: string; lat: number; lon: number }

/** Same-name labels closer than this are dropped (one taxiway is often split into many short OSM sections). */
const MIN_SPACING_NM = 150 / 1852;

/** The point halfway along a line, by length. */
function midpoint(line: LatLonPair[]): LatLonPair {
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    const d = distanceNm({ lat: line[i - 1]![0], lon: line[i - 1]![1] }, { lat: line[i]![0], lon: line[i]![1] });
    seg.push(d);
    total += d;
  }
  let left = total / 2;
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i]! || i === seg.length - 1) {
      const f = seg[i]! === 0 ? 0 : Math.min(1, left / seg[i]!);
      const [a, b] = [line[i]!, line[i + 1]!];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    left -= seg[i]!;
  }
  return line[0]!;
}

/** Taxiway name labels: midpoint of each named section, skipping near-duplicates of the same name. */
export function taxiwayLabels(layout: AirportLayout): MapLabel[] {
  const out: MapLabel[] = [];
  for (const t of layout.taxiways) {
    if (!t.ref) continue;
    const [lat, lon] = midpoint(t.line);
    const r = (n: number) => Math.round(n * 1e7) / 1e7;
    const crowded = out.some(o => o.text === t.ref && distanceNm(o, { lat, lon }) < MIN_SPACING_NM);
    if (!crowded) out.push({ text: t.ref, lat: r(lat), lon: r(lon) });
  }
  return out;
}

/** Runway designators at each end, e.g. "09L" at the first point and "27R" at the last. */
export function runwayLabels(layout: AirportLayout): MapLabel[] {
  const out: MapLabel[] = [];
  for (const rw of layout.runways) {
    if (!rw.ref) continue;
    const ends = rw.ref.split('/').map(s => s.trim()).filter(Boolean);
    const first = rw.line[0]!, last = rw.line[rw.line.length - 1]!;
    if (ends[0]) out.push({ text: ends[0], lat: first[0], lon: first[1] });
    if (ends[1]) out.push({ text: ends[1], lat: last[0], lon: last[1] });
  }
  return out;
}
