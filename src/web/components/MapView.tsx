import { useEffect, useRef, useState } from 'preact/hooks';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { AirportLayout, Point, RouteState, Telemetry } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';
import { pushTrail, type TrailPoint } from '../logic/trail';
import { runwayLabels, taxiwayLabels } from '../logic/airportDiagram';

interface Props {
  route: RouteState | null;
  /** Live telemetry only; null when the sim is not live (aircraft + trail are hidden). */
  telemetry: Telemetry | null;
  send: (msg: ClientMsg) => void;
}

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function aircraftIcon(deg: number): L.DivIcon {
  return L.divIcon({
    className: 'aircraft-icon',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    html:
      `<svg viewBox="0 0 24 24" width="28" height="28" style="transform:rotate(${deg}deg)">` +
      '<path d="M12 2 L14 9 L22 14 L22 16 L14 13.5 L13.5 19 L16 21 L16 22 L12 21 L8 22 L8 21 L10.5 19 L10 13.5 L2 16 L2 14 L10 9 Z" ' +
      'fill="#5ad1ff" stroke="#0b0f14" stroke-width="1"/></svg>',
  });
}

/** Zoom levels at which the airport diagram appears: outlines, then taxiway/runway names, then stand numbers. */
const AIRPORT_ZOOM = { shapes: 13, names: 15, stands: 16 };
const AIRPORT_ZOOM_TO = 15;

/** Draws one airport's ground layout into three layers so each can appear at its own zoom. */
function drawAirport(a: AirportLayout, shapes: L.LayerGroup, names: L.LayerGroup, stands: L.LayerGroup): void {
  for (const ap of a.aprons) L.polygon(ap, { color: '#8b949e', weight: 1, opacity: 0.5, fillColor: '#8b949e', fillOpacity: 0.18, interactive: false }).addTo(shapes);
  for (const t of a.taxiways) L.polyline(t.line, { color: '#f2c94c', weight: 2, opacity: 0.85, interactive: false }).addTo(shapes);
  for (const r of a.runways) L.polyline(r.line, { color: '#e6edf3', weight: 7, opacity: 0.9, interactive: false }).addTo(shapes);
  const label = (text: string, lat: number, lon: number, cls: string, layer: L.LayerGroup) =>
    L.marker([lat, lon], { icon: labelIcon(text, cls), interactive: false, keyboard: false }).addTo(layer);
  for (const l of taxiwayLabels(a)) label(l.text, l.lat, l.lon, 'apt-twy', names);
  for (const l of runwayLabels(a)) label(l.text, l.lat, l.lon, 'apt-rwy', names);
  for (const s of a.stands) label(s.ref, s.lat, s.lon, 'apt-stand', stands);
}

function labelIcon(text: string, cls: string): L.DivIcon {
  const el = document.createElement('span');
  el.textContent = text; // escapes the ident
  return L.divIcon({ className: `fix-label ${cls}`, html: el.outerHTML, iconSize: [0, 0] });
}

export function MapView({ route, telemetry, send }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const trailLineRef = useRef<L.Polyline | null>(null);
  const aircraftRef = useRef<L.Marker | null>(null);
  const trailRef = useRef<TrailPoint[]>([]);
  const fittedForRef = useRef<string | null>(null);
  const airportLayersRef = useRef<{ shapes: L.LayerGroup; names: L.LayerGroup; stands: L.LayerGroup } | null>(null);
  const followRef = useRef(true);
  const [follow, setFollow] = useState(true);
  const [dismissedError, setDismissedError] = useState<string | null>(null);

  followRef.current = follow;

  // Create the map once.
  useEffect(() => {
    const el = containerRef.current!;
    const map = L.map(el, { zoomControl: true, attributionControl: true }).setView([51.47, -0.45], 6);
    L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    // Airport diagram (OpenStreetMap ground layout): each layer only shown when zoomed in far enough.
    const apt = { shapes: L.layerGroup(), names: L.layerGroup(), stands: L.layerGroup() };
    airportLayersRef.current = apt;
    const showAirport = () => {
      const z = map.getZoom();
      for (const [layer, min] of [[apt.shapes, AIRPORT_ZOOM.shapes], [apt.names, AIRPORT_ZOOM.names], [apt.stands, AIRPORT_ZOOM.stands]] as const) {
        if (z >= min) layer.addTo(map); else layer.remove();
      }
    };
    map.on('zoomend', showAirport);
    showAirport();
    trailLineRef.current = L.polyline([], { color: '#ffb84d', weight: 2, opacity: 0.8 }).addTo(map);
    map.on('dragstart', () => setFollow(false));
    mapRef.current = map;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      routeLayerRef.current = null;
      airportLayersRef.current = null;
      trailLineRef.current = null;
      aircraftRef.current = null;
    };
  }, []);

  // Route layers; fit bounds only for a new route.
  const r = route?.route ?? null;
  useEffect(() => {
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    if (!r) return;
    const pts = [r.origin, ...r.fixes, r.destination];
    const latlngs = pts.map((p) => [p.lat, p.lon] as L.LatLngTuple);
    L.polyline(latlngs, { color: '#3ddc84', weight: 3, opacity: 0.85 }).addTo(layer);
    for (const f of r.fixes) {
      const vnav = f.ident === 'TOC' || f.ident === 'TOD';
      const color = vnav ? '#c792ea' : '#3ddc84';
      L.circleMarker([f.lat, f.lon], { radius: vnav ? 5 : 3, color, fillColor: '#0b0f14', fillOpacity: 1, weight: 2 }).addTo(layer);
      L.marker([f.lat, f.lon], { icon: labelIcon(f.ident, vnav ? 'fix vnav' : 'fix'), interactive: false, keyboard: false }).addTo(layer);
    }
    for (const p of [r.origin, r.destination]) {
      L.circleMarker([p.lat, p.lon], { radius: 6, color: '#5ad1ff', fillColor: '#5ad1ff', fillOpacity: 0.9, weight: 2 }).addTo(layer);
      L.marker([p.lat, p.lon], { icon: labelIcon(p.ident, 'airport'), interactive: false, keyboard: false }).addTo(layer);
    }
    if (fittedForRef.current !== r.fetchedAt) {
      fittedForRef.current = r.fetchedAt;
      map.fitBounds(L.latLngBounds(latlngs), { padding: [30, 30] });
    }
  }, [r]);

  // Airport diagrams for departure and destination (the server caches them; first fetch can be slow).
  const airportsKey = r ? `${r.origin.ident} ${r.destination.ident}` : '';
  useEffect(() => {
    const layers = airportLayersRef.current;
    if (!layers) return;
    for (const l of Object.values(layers)) l.clearLayers();
    if (!r) return;
    let cancelled = false;
    for (const p of [r.origin, r.destination]) {
      fetch(`/api/airport/${encodeURIComponent(p.ident)}`, { credentials: 'same-origin' })
        .then(res => (res.ok ? (res.json() as Promise<AirportLayout>) : null))
        .then(a => { if (a && !cancelled) drawAirport(a, layers.shapes, layers.names, layers.stands); })
        .catch(() => { /* no diagram for this airport: the map still works */ });
    }
    return () => { cancelled = true; };
  }, [airportsKey]);

  const zoomTo = (p: Point) => {
    setFollow(false);
    mapRef.current?.setView([p.lat, p.lon], AIRPORT_ZOOM_TO);
  };

  // Aircraft + trail: only while telemetry is live.
  useEffect(() => {
    const map = mapRef.current;
    const trailLine = trailLineRef.current;
    if (!map || !trailLine) return;
    if (!telemetry) {
      aircraftRef.current?.remove();
      aircraftRef.current = null;
      trailRef.current = []; // telemetry gap: don't join the old trail to wherever the aircraft reappears
      trailLine.setLatLngs([]);
      return;
    }
    const ll: L.LatLngTuple = [telemetry.lat, telemetry.lon];
    trailRef.current = pushTrail(trailRef.current, { lat: telemetry.lat, lon: telemetry.lon, t: Date.now() });
    trailLine.setLatLngs(trailRef.current.map((p) => [p.lat, p.lon] as L.LatLngTuple));
    if (!aircraftRef.current) {
      aircraftRef.current = L.marker(ll, { icon: aircraftIcon(telemetry.trackDeg), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
    } else {
      aircraftRef.current.setLatLng(ll);
      aircraftRef.current.setIcon(aircraftIcon(telemetry.trackDeg));
    }
    if (followRef.current) map.panTo(ll, { animate: false });
  }, [telemetry]);

  // Re-centre when Follow is switched back on.
  useEffect(() => {
    if (follow && telemetry && mapRef.current) mapRef.current.panTo([telemetry.lat, telemetry.lon], { animate: false });
  }, [follow]);

  const error = route?.error ?? null;
  return (
    <section class="area map panel map-panel">
      <div class="map-canvas" ref={containerRef} />
      <div class="map-controls">
        <label class="map-btn">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow((e.target as HTMLInputElement).checked)} /> Follow
        </label>
        {r && <button class="map-btn" type="button" title={`Zoom to ${r.origin.ident}`} onClick={() => zoomTo(r.origin)}>DEP</button>}
        {r && <button class="map-btn" type="button" title={`Zoom to ${r.destination.ident}`} onClick={() => zoomTo(r.destination)}>ARR</button>}
        <button class="map-btn" type="button" onClick={() => send({ type: 'reloadRoute' })}>Reload route</button>
      </div>
      {route?.loading ? <div class="map-spinner" role="status" aria-label="Loading route" /> : null}
      {error && error !== dismissedError ? (
        <div class="map-error" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setDismissedError(error)}>×</button>
        </div>
      ) : null}
    </section>
  );
}
