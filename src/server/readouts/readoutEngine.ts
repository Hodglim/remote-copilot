import { EventEmitter } from 'node:events';
import type { RadioState, ReadoutDisplay, ReadoutsState, Result } from '../../shared/types';
import type { SimSource } from '../sim/simSource';
import { findMap, toReadoutDef, type ControlMap, type RadioEntry, type ReadoutEntry } from '../config/controlMap';

const WATCH_OWNER = 'readouts';
const NO_RADIO: RadioState = { available: false, verified: false, comActive: null, comStandby: null, squawk: null };

/** 118.000-136.990 MHz with a 5 kHz grid (covers 25 kHz and 8.33 kHz channel numbers). */
export function parseFrequency(input: string): number | null {
  const m = /^\s*(\d{3})(?:\.(\d{1,3}))?\s*$/.exec(input);
  if (!m) return null;
  const khz = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  if (khz < 118_000 || khz > 136_990 || khz % 5 !== 0) return null;
  return khz;
}

/** Four octal digits (0-7). */
export function parseSquawk(input: string): string | null {
  const s = input.trim();
  return /^[0-7]{4}$/.test(s) ? s : null;
}

/** The sim's transponder value as four digits: accepts plain decimal digits (7000) or BCD16 (0x7000 = 28672). */
export function squawkFromRaw(raw: number): string | null {
  if (!Number.isFinite(raw) || raw < 0) return null;
  const n = Math.round(raw);
  const dec = String(n).padStart(4, '0');
  if (n <= 7777 && /^[0-7]{4}$/.test(dec)) return dec;
  const bcd = n.toString(16).padStart(4, '0');
  return /^[0-7]{4}$/.test(bcd) ? bcd : null;
}

const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (all, k: string) => vars[k] ?? all);

/**
 * Read-only cockpit readouts (FCU values, AP/A-THR, master warning/caution) and the COM1/transponder
 * panel, both described per aircraft in the control map. Values are raw sim readbacks; null = unknown.
 */
export class ReadoutEngine extends EventEmitter<{ changed: [] }> {
  private connected = false;
  private title: string | null = null;
  private map: ControlMap | null = null;
  private readonly raw = new Map<string, number>();

  constructor(private readonly sim: SimSource, private maps: ControlMap[]) {
    super();
    sim.on('status', s => { this.connected = s === 'connected'; if (!this.connected) { this.raw.clear(); this.emit('changed'); } });
    sim.on('aircraft', t => this.onAircraft(t));
    sim.on('value', (rpn, v) => { if (this.watched().has(rpn) && this.raw.get(rpn) !== v) { this.raw.set(rpn, v); this.emit('changed'); } });
    sim.on('unknown', rpns => { let any = false; for (const r of rpns) any = this.raw.delete(r) || any; if (any) this.emit('changed'); });
  }

  setMaps(maps: ControlMap[]): void {
    this.maps = maps;
    if (this.title !== null) this.onAircraft(this.title);
  }

  private onAircraft(title: string | null): void {
    this.title = title;
    this.map = findMap(this.maps, title);
    const w = this.watched();
    for (const k of [...this.raw.keys()]) if (!w.has(k)) this.raw.delete(k);
    this.sim.watch(WATCH_OWNER, [...w]);
    this.emit('changed');
  }

  private readouts(): ReadoutEntry[] { return this.map?.readouts ?? []; }
  private radioEntry(): RadioEntry | undefined { return this.map?.radio; }

  private watched(): Set<string> {
    const s = new Set(this.readouts().flatMap(r => [r.read, r.dashes, r.dot].filter((x): x is string => !!x)));
    const r = this.radioEntry();
    if (r) for (const rpn of [r.comActive, r.comStandby, r.squawk]) s.add(rpn);
    return s;
  }

  private val(rpn: string): number | null {
    return this.connected ? (this.raw.get(rpn) ?? null) : null;
  }

  view(): ReadoutsState {
    const values: Record<string, number | null> = {};
    const display: Record<string, ReadoutDisplay> = {};
    const on = (rpn: string | undefined) => rpn !== undefined && (this.val(rpn) ?? 0) !== 0;
    for (const r of this.readouts()) {
      values[r.id] = this.val(r.read);
      if (r.dashes || r.dot) display[r.id] = { dashes: on(r.dashes), dot: on(r.dot) };
    }
    return { defs: this.readouts().map(toReadoutDef), values, display };
  }

  /** Raw value of one readout, e.g. 'fcu_alt' for the "1000 to go" callout. */
  value(id: string): number | null {
    const r = this.readouts().find(x => x.id === id);
    return r ? this.val(r.read) : null;
  }

  radio(): RadioState {
    const r = this.radioEntry();
    if (!r) return NO_RADIO;
    const mhz = (rpn: string) => { const v = this.val(rpn); return v === null ? null : Math.round(v * 1000) / 1000; };
    const sq = this.val(r.squawk);
    return {
      available: true, verified: r.verified, ...(r.notes ? { notes: r.notes } : {}),
      comActive: mhz(r.comActive), comStandby: mhz(r.comStandby), squawk: sq === null ? null : squawkFromRaw(sq),
    };
  }

  radioCommand(cmd: { action: 'setStandby' | 'setSquawk' | 'swap'; value?: string }): Result {
    if (!this.connected) return { ok: false, error: 'Sim not connected' };
    const r = this.radioEntry();
    if (!r) return { ok: false, error: 'No radio mapping for this aircraft' };
    let rpn: string;
    if (cmd.action === 'swap') rpn = r.comSwap;
    else if (cmd.action === 'setStandby') {
      const khz = parseFrequency(cmd.value ?? '');
      if (khz === null) return { ok: false, error: 'Frequency must be 118.000-136.990' };
      rpn = fill(r.comStandbySet, { hz: String(khz * 1000), khz: String(khz), mhz: (khz / 1000).toFixed(3) });
    } else {
      const code = parseSquawk(cmd.value ?? '');
      if (code === null) return { ok: false, error: 'Squawk must be four digits 0-7' };
      rpn = fill(r.squawkSet, { code: String(Number(code)), bcd: String(parseInt(code, 16)) });
    }
    this.sim.execute(rpn).catch(() => { /* the readback shows whether it took */ });
    return { ok: true };
  }
}
