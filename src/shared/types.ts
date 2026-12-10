export type SimStatus = 'connected' | 'disconnected';
export interface Telemetry { altFt: number; hdgDeg: number; iasKt: number; vsFpm: number; gsKt: number; lat: number; lon: number; trackDeg: number }
export type ControlKind = 'toggle' | 'multi' | 'lever';
export type Capability = 'full' | 'readOnly' | 'writeOnly';
export interface ControlDef {
  id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  positions: { value: string; label: string; settable: boolean }[];
  capability: Capability; verified: boolean; notes?: string;
}
export interface ControlState { id: string; value: string | null; status: 'idle' | 'pending' | 'failed'; target?: string }
export interface ChecklistItemView { challenge: string; response: string; ticked: boolean; auto: 'match' | 'mismatch' | 'none' }
export interface ChecklistView { id: string; title: string; items: ChecklistItemView[]; complete: boolean }
export interface ChecklistsState { activeId: string | null; lists: ChecklistView[] }
export interface Point { ident: string; lat: number; lon: number }
export interface Route { origin: Point; destination: Point; fixes: Point[]; fetchedAt: string }
export interface RouteState { route: Route | null; error: string | null; loading: boolean }
/** Used by control, checklist and mapping engines. */
export type Result = { ok: true } | { ok: false; error: string };
export interface AppState {
  sim: SimStatus; aircraft: { title: string | null; mapId: string | null };
  telemetry: Telemetry | null; controls: { defs: ControlDef[]; states: Record<string, ControlState> };
  checklists: ChecklistsState; route: RouteState; clients: number;
}
