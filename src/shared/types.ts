export type SimStatus = 'connected' | 'disconnected';
export interface Telemetry {
  altFt: number; hdgDeg: number; iasKt: number; vsFpm: number; gsKt: number; lat: number; lon: number; trackDeg: number;
  /** Height above ground (ft). Optional: older sources and tests don't send it. */
  aglFt?: number;
  onGround?: boolean;
  /** Total fuel on board, kg. */
  fuelKg?: number;
  /** Vertical load factor (1 = level flight). */
  gForce?: number;
}
export type ControlKind = 'toggle' | 'multi' | 'lever';
export type Capability = 'full' | 'readOnly' | 'writeOnly';
/** Interlock: a position may only be selected while another control reads one of `equals`. */
export interface Requirement { control: string; equals: string[] }
export interface ControlDef {
  id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  positions: { value: string; label: string; settable: boolean; requires?: Requirement }[];
  capability: Capability; verified: boolean; notes?: string;
  /** For a readout: the control it belongs under (shown as a status line beneath it). */
  attachTo?: string;
}
export interface ControlState { id: string; value: string | null; status: 'idle' | 'pending' | 'failed'; target?: string }
export interface ChecklistItemView { challenge: string; response: string; ticked: boolean; auto: 'match' | 'mismatch' | 'none' }
export interface ChecklistView { id: string; title: string; items: ChecklistItemView[]; complete: boolean }
export interface ChecklistsState { activeId: string | null; lists: ChecklistView[] }
export interface Point { ident: string; lat: number; lon: number }
/** Planned fuel on board at a distance along the route (all fuel in kg). */
export interface FuelPoint { ident: string; lat: number; lon: number; distNm: number; fuelKg: number }
/** Extra SimBrief OFP data. Every field is optional in the OFP, so every value can be null. Weights/fuel in kg. */
export interface FlightPlan {
  callsign: string | null;
  cruiseAltFt: number | null;
  originRunway: string | null; destRunway: string | null;
  /** First planned alternate airport (ICAO), if any. */
  alternate: string | null;
  originElevFt: number | null; destElevFt: number | null;
  transAltFt: number | null; transLevelFt: number | null;
  /** Units the OFP was planned in; the dashboard shows fuel/weights in these. */
  units: 'kg' | 'lb';
  weights: { zfw: number | null; tow: number | null; ldw: number | null };
  fuel: { block: number | null; takeoff: number | null; landing: number | null; reserve: number | null; alternate: number | null };
  fuelProfile: FuelPoint[];
  toc: Point | null; tod: Point | null;
  weather: { originMetar: string | null; destMetar: string | null; originTaf: string | null; destTaf: string | null };
  /** From the OFP takeoff performance (TLR) section, when SimBrief produced one for the planned runway. */
  vspeeds: { v1: number | null; vr: number | null; v2: number | null; flaps: string | null } | null;
}
export interface Route { origin: Point; destination: Point; fixes: Point[]; fetchedAt: string; plan?: FlightPlan }

/** [lat, lon] */
export type LatLonPair = [number, number];
/** Airport ground layout from OpenStreetMap, for the taxi diagram on the map. */
export interface AirportLayout {
  icao: string;
  runways: { ref: string | null; widthM: number | null; line: LatLonPair[] }[];
  /** Taxiways and taxilanes; ref is the name shown to pilots ("A", "B2"), when mapped. */
  taxiways: { ref: string | null; line: LatLonPair[] }[];
  aprons: LatLonPair[][];
  /** Stands/gates that have a number. */
  stands: { ref: string; lat: number; lon: number }[];
}

/** Shared briefing values: typed in by either pilot, some prefilled from the OFP. */
export const BRIEFING_FIELDS = ['v1', 'vr', 'v2', 'vapp', 'f', 's', 'gd', 'minimumsFt', 'transAltFt', 'transLevelFt'] as const;
export type BriefingField = typeof BRIEFING_FIELDS[number];
export type Briefing = Record<BriefingField, number | null>;

export type CueKind = 'call' | 'action' | 'ok' | 'warn' | 'pa';
/** A callout prompt, reminder or cabin announcement, shown on every dashboard. */
export interface Cue { seq: number; at: number; kind: CueKind; text: string; detail?: string; /** PA id, for the cockpit speaker to play. */ pa?: string; speech?: string }

export type ReadoutFormat = 'speed' | 'heading' | 'altitude' | 'vs' | 'flag' | 'number';
export interface ReadoutDef { id: string; label: string; format: ReadoutFormat; group: string; verified: boolean; notes?: string; alert?: 'warning' | 'caution' }
/** How an FCU window is drawn: dashes instead of the number, and/or the managed dot. */
export interface ReadoutDisplay { dashes: boolean; dot: boolean }
export interface ReadoutsState {
  defs: ReadoutDef[]; values: Record<string, number | null>;
  /** Only for readouts with `dashes`/`dot` reads mapped. */
  display?: Record<string, ReadoutDisplay>;
}

export interface RadioState {
  available: boolean; verified: boolean; notes?: string;
  /** MHz */
  comActive: number | null; comStandby: number | null;
  /** Four octal digits, e.g. "7000". */
  squawk: string | null;
}
/** Aircraft limits used by the flap helper (knots, keyed by flaps position value). */
export interface AircraftLimits { vfe: Record<string, number>; notes?: string }
export interface RouteState { route: Route | null; error: string | null; loading: boolean }
/** Used by control, checklist and mapping engines. */
export type Result = { ok: true } | { ok: false; error: string };
export interface AppState {
  sim: SimStatus; aircraft: { title: string | null; mapId: string | null };
  telemetry: Telemetry | null;
  /** columns: optional dashboard arrangement, columns of stacked control-group names (from the control map). */
  controls: { defs: ControlDef[]; states: Record<string, ControlState>; columns?: string[][]; limits?: AircraftLimits };
  checklists: ChecklistsState; route: RouteState; clients: number;
  /** Optional so older snapshots/tests stay valid; the server always sends them. */
  briefing?: Briefing;
  /** Newest first, at most CUE_HISTORY. */
  cues?: Cue[];
  /** The current or last flight's debrief; null before the first flight. */
  debrief?: Debrief | null;
  readouts?: ReadoutsState;
  radio?: RadioState;
}

/** One flight, from first taxi (or from load, if the sim started airborne) to engines off at the gate. */
export interface Debrief {
  status: 'taxi' | 'airborne' | 'landed' | 'complete';
  origin: string | null; destination: string | null;
  /** Epoch ms; null = not reached (or the sim started past it). */
  blockOffAt: number | null; takeoffAt: number | null; landingAt: number | null; blockOnAt: number | null;
  takeoffFuelKg: number | null; landingFuelKg: number | null; plannedLandingFuelKg: number | null; units: 'kg' | 'lb';
  maxAltFt: number; airDistanceNm: number;
  touchdown: { vsFpm: number; g: number | null; iasKt: number; bounces: number } | null;
  gates: { ft: number; stable: boolean; detail?: string }[];
  goArounds: number;
  rejectedTakeoff: boolean;
  /** Times the flap limit speed was exceeded, and by how much at worst. */
  flapOverspeeds: number; maxFlapOverKt: number;
  callouts: number;
  /** Filled in at the end of the flight. */
  checklists: { id: string; title: string; complete: boolean }[];
}