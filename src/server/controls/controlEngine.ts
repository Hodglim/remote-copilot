import { EventEmitter } from 'node:events';
import type { ControlDef, ControlState, Result } from '../../shared/types';
import type { SimSource } from '../sim/simSource';
import { capabilityOf, findMap, toDef, type ControlEntry, type ControlMap, type PositionDef } from '../config/controlMap';

const RAW_TOLERANCE = 0.001;
const WATCH_OWNER = 'controls';

/** Maps a raw sim value to a position value: exact `raw` (±0.001) or inclusive range; first match wins. */
export function rawToValue(positions: PositionDef[], raw: number): string | null {
  for (const p of positions) {
    if (p.raw === undefined) continue;
    if (Array.isArray(p.raw)) {
      if (raw >= p.raw[0] && raw <= p.raw[1]) return p.value;
    } else if (Math.abs(raw - p.raw) <= RAW_TOLERANCE) {
      return p.value;
    }
  }
  return null;
}

/**
 * Owns control states. A control's value is only ever derived from a raw value read from the sim;
 * commands set `pending` until the sim reflects the target, or `failed` after the confirm timeout.
 */
export class ControlEngine extends EventEmitter<{ changed: [] }> {
  private connected = false;
  private title: string | null = null;
  private map: ControlMap | null = null;
  private byId = new Map<string, ControlEntry>();
  private defList: ControlDef[] = [];
  private stateMap: Record<string, ControlState> = {};
  /** Last raw value per watched rpn. Cleared on disconnect; pruned to the watch set on map change. */
  private readonly raw = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly sim: SimSource, private maps: ControlMap[]) {
    super();
    sim.on('status', s => this.onStatus(s === 'connected'));
    sim.on('aircraft', t => this.onAircraft(t));
    sim.on('value', (rpn, v) => this.onValue(rpn, v));
    sim.on('unknown', rpns => this.onUnknown(rpns));
  }

  /** Swaps in reloaded maps (e.g. after a mapping save) and re-derives defs/states for the current aircraft. */
  setMaps(maps: ControlMap[]): void {
    this.maps = maps;
    if (this.title !== null) this.onAircraft(this.title);
  }

  mapId(): string | null { return this.map?.id ?? null; }
  columns(): string[][] | undefined { return this.map?.columns; }
  limits(): ControlMap['limits'] { return this.map?.limits; }
  defs(): ControlDef[] { return this.defList; }
  states(): Record<string, ControlState> { return this.stateMap; }
  valueOf(id: string): string | null { return this.stateMap[id]?.value ?? null; }

  command(id: string, value: string): Result {
    if (!this.connected) return { ok: false, error: 'Sim not connected' };
    if (!this.map) return { ok: false, error: `No control map for ${this.title ?? '<unknown aircraft>'}` };
    const entry = this.byId.get(id);
    if (!entry) return { ok: false, error: `Unknown control "${id}"` };
    const capability = capabilityOf(entry);
    if (capability === 'readOnly') return { ok: false, error: `Control "${id}" is read-only` };
    const pos = entry.positions.find(p => p.value === value);
    if (!pos) return { ok: false, error: `Control "${id}" has no position "${value}"` };
    if (!pos.set) return { ok: false, error: `Position "${value}" of control "${id}" is not settable` };
    if (pos.requires) {
      // Interlock: only send when the required control is READ in an allowed position (unknown = refuse).
      const req = pos.requires;
      const now = this.stateMap[req.control]?.value ?? null;
      if (now === null || !req.equals.includes(now)) {
        const reqLabel = this.byId.get(req.control)?.label ?? req.control;
        return { ok: false, error: `${entry.label} ${pos.label} needs ${reqLabel} at ${req.equals.join(' or ')}` };
      }
    }

    this.sim.execute(pos.set).catch(() => { /* unconfirmed writes surface via the confirm timeout */ });
    if (capability === 'writeOnly') return { ok: true };

    this.clearTimer(id);
    const cur = this.stateMap[id]!;
    if (cur.value === value) {
      // Sim already reads the target; nothing to confirm.
      this.setState(id, { id, value: cur.value, status: 'idle' });
      return { ok: true };
    }
    this.setState(id, { id, value: cur.value, status: 'pending', target: value });
    const timer = setTimeout(() => {
      this.timers.delete(id);
      const s = this.stateMap[id];
      if (s && s.status === 'pending') this.setState(id, { id, value: s.value, status: 'failed', target: s.target! });
    }, entry.confirmTimeoutMs);
    this.timers.set(id, timer);
    return { ok: true };
  }

  // ---- sim events ----

  private onStatus(connected: boolean): void {
    this.connected = connected;
    if (connected) return;
    // We no longer know anything about the sim.
    this.clearAllTimers();
    this.raw.clear();
    for (const id of Object.keys(this.stateMap)) this.stateMap[id] = { id, value: null, status: 'idle' };
    this.emit('changed');
  }

  private onAircraft(title: string | null): void {
    this.clearAllTimers();
    this.title = title;
    this.map = findMap(this.maps, title);
    const controls = this.map?.controls ?? [];
    this.byId = new Map(controls.map(c => [c.id, c]));
    this.defList = controls.map(toDef);
    const reads = [...new Set(controls.flatMap(c => (c.read ? [c.read] : [])))];
    for (const rpn of [...this.raw.keys()]) if (!reads.includes(rpn)) this.raw.delete(rpn);
    this.stateMap = {};
    for (const c of controls) this.stateMap[c.id] = { id: c.id, value: this.derive(c), status: 'idle' };
    // May synchronously emit 'value' for newly watched rpns; state is already in place.
    this.sim.watch(WATCH_OWNER, reads);
    this.emit('changed');
  }

  private onValue(rpn: string, rawValue: number): void {
    this.raw.set(rpn, rawValue);
    if (!this.map) return;
    for (const c of this.map.controls) {
      if (c.read !== rpn) continue;
      const s = this.stateMap[c.id]!;
      const value = rawToValue(c.positions, rawValue);
      if (s.status === 'pending' && value === s.target) {
        this.clearTimer(c.id);
        this.setState(c.id, { id: c.id, value, status: 'idle' });
      } else if (value !== s.value) {
        if (s.status === 'failed') this.setState(c.id, { id: c.id, value, status: 'idle' });
        else this.setState(c.id, { ...s, value });
      }
    }
  }

  /** Readback lost for these rpns: drop the cached raw values and show the controls as unknown (status kept). */
  private onUnknown(rpns: string[]): void {
    const lost = new Set(rpns);
    for (const r of lost) this.raw.delete(r);
    if (!this.map) return;
    for (const c of this.map.controls) {
      if (!c.read || !lost.has(c.read)) continue;
      const s = this.stateMap[c.id]!;
      if (s.value !== null) this.setState(c.id, { ...s, value: null });
    }
  }

  // ---- helpers ----

  private derive(c: ControlEntry): string | null {
    if (!c.read) return null;
    const r = this.raw.get(c.read);
    return r === undefined ? null : rawToValue(c.positions, r);
  }

  private setState(id: string, s: ControlState): void {
    this.stateMap[id] = s;
    this.emit('changed');
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(id);
  }

  private clearAllTimers(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
