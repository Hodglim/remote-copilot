import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { AircraftLimits, Capability, ControlDef, ControlKind, ReadoutDef, ReadoutFormat, Requirement } from '../../shared/types';

export interface PositionDef { value: string; label: string; raw?: number | [number, number]; set?: string; requires?: Requirement }
export interface ControlEntry {
  id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  read?: string; positions: PositionDef[]; confirmTimeoutMs: number; verified: boolean; notes?: string;
  /** Readout shown as a status line under this control id. */
  attachTo?: string;
}
export interface ReadoutEntry {
  id: string; label: string; group: string; format: ReadoutFormat; read: string; verified: boolean; notes?: string;
  /** Non-zero = the cockpit window shows dashes instead of the number (e.g. managed SPD/HDG, V/S not selected). */
  dashes?: string;
  /** Non-zero = the cockpit window shows the managed dot. */
  dot?: string;
  alert?: 'warning' | 'caution';
}
/** COM1 + transponder. Templates: {hz} {khz} {mhz} (standby freq), {bcd} {code} (squawk). */
export interface RadioEntry {
  comActive: string; comStandby: string; comStandbySet: string; comSwap: string;
  squawk: string; squawkSet: string; verified: boolean; notes?: string;
}
export interface ControlMap {
  id: string; match: string[]; controls: ControlEntry[]; file: string;
  limits?: AircraftLimits; readouts?: ReadoutEntry[]; radio?: RadioEntry;
  /** Optional dashboard arrangement: columns, each a stack of group names. */
  columns?: string[][];
}

const position = z.object({
  value: z.string().min(1),
  label: z.string(),
  raw: z.union([z.number(), z.tuple([z.number(), z.number()])]).optional(),
  set: z.string().min(1).optional(),
  requires: z.object({ control: z.string().min(1), equals: z.array(z.string().min(1)).min(1) }).optional(),
});
const control = z.object({
  id: z.string().min(1),
  label: z.string(),
  group: z.string(),
  kind: z.enum(['toggle', 'multi', 'lever']),
  display: z.enum(['switch', 'indicator']).default('switch'),
  read: z.string().min(1).optional(),
  positions: z.array(position).min(1),
  confirmTimeoutMs: z.number().int().positive().default(1000),
  verified: z.boolean().default(false),
  notes: z.string().optional(),
  attachTo: z.string().min(1).optional(),
});
const mapSchema = z.object({
  id: z.string().min(1),
  // Substring match on the aircraft title: an empty/blank entry would claim every aircraft.
  match: z.array(z.string().refine(s => s.trim().length > 0, 'match entries must not be empty')).min(1),
  controls: z.array(control),
  columns: z.array(z.array(z.string().min(1)).min(1)).optional(),
  limits: z.object({ vfe: z.record(z.string(), z.number().positive()), notes: z.string().optional() }).optional(),
  readouts: z.array(z.object({
    id: z.string().min(1), label: z.string(), group: z.string().default('FCU'),
    format: z.enum(['speed', 'heading', 'altitude', 'vs', 'flag', 'number']),
    read: z.string().min(1), verified: z.boolean().default(false), notes: z.string().optional(),
    alert: z.enum(['warning', 'caution']).optional(),
    dashes: z.string().min(1).optional(), dot: z.string().min(1).optional(),
  })).optional(),
  radio: z.object({
    comActive: z.string().min(1), comStandby: z.string().min(1), comStandbySet: z.string().min(1), comSwap: z.string().min(1),
    squawk: z.string().min(1), squawkSet: z.string().min(1), verified: z.boolean().default(false), notes: z.string().optional(),
  }).optional(),
});

function validateMap(m: z.infer<typeof mapSchema>, file: string): void {
  const ids = new Set<string>();
  for (const c of m.controls) {
    if (ids.has(c.id)) throw new Error(`${file}: duplicate control id "${c.id}"`);
    ids.add(c.id);
    if (!c.read && !c.positions.some(p => p.set)) {
      throw new Error(`${file}: control "${c.id}" has neither read nor any position with set`);
    }
    const values = new Set<string>();
    for (const p of c.positions) {
      if (values.has(p.value)) throw new Error(`${file}: control "${c.id}" has duplicate position value "${p.value}"`);
      values.add(p.value);
    }
  }
  for (const c of m.controls) {
    for (const p of c.positions) {
      if (!p.requires) continue;
      const target = m.controls.find(x => x.id === p.requires!.control);
      if (!target) {
        throw new Error(`${file}: control "${c.id}" position "${p.value}" requires unknown control "${p.requires.control}"`);
      }
      for (const v of p.requires.equals) {
        if (!target.positions.some(tp => tp.value === v)) {
          throw new Error(`${file}: control "${c.id}" position "${p.value}" requires "${target.id}" = "${v}", which is not one of its positions`);
        }
      }
    }
  }
  for (const c of m.controls) {
    if (c.attachTo === undefined) continue;
    if (c.attachTo === c.id || !ids.has(c.attachTo)) {
      throw new Error(`${file}: control "${c.id}" has attachTo "${c.attachTo}", which is not another control in this map`);
    }
  }
  const readoutIds = new Set<string>();
  for (const r of m.readouts ?? []) {
    if (readoutIds.has(r.id)) throw new Error(`${file}: duplicate readout id "${r.id}"`);
    readoutIds.add(r.id);
  }
  if (m.columns) {
    const groups = new Set(m.controls.map(c => c.group));
    const seen = new Set<string>();
    for (const g of m.columns.flat()) {
      if (!groups.has(g)) throw new Error(`${file}: columns names group "${g}" but no control uses it`);
      if (seen.has(g)) throw new Error(`${file}: columns lists group "${g}" more than once`);
      seen.add(g);
    }
  }
}

export function loadControlMaps(dir = 'config/aircraft'): ControlMap[] {
  const files = readdirSync(dir).filter(f => f.endsWith('.yaml') && !f.endsWith('.candidates.yaml')).sort();
  return files.map(f => {
    const file = join(dir, f);
    let raw: unknown;
    try {
      raw = parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`${file}: cannot read/parse: ${(e as Error).message}`);
    }
    const r = mapSchema.safeParse(raw);
    if (!r.success) {
      const msg = r.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
      throw new Error(`${file}: invalid control map: ${msg}`);
    }
    validateMap(r.data, file);
    return { ...r.data, controls: r.data.controls as ControlEntry[], readouts: r.data.readouts as ReadoutEntry[] | undefined, file };
  });
}

export function capabilityOf(c: ControlEntry): Capability {
  const anySet = c.positions.some(p => p.set);
  if (!c.read) return 'writeOnly';
  return anySet ? 'full' : 'readOnly';
}

export function toDef(c: ControlEntry): ControlDef {
  const def: ControlDef = {
    id: c.id, label: c.label, group: c.group, kind: c.kind, display: c.display,
    positions: c.positions.map(p => ({ value: p.value, label: p.label, settable: !!p.set, ...(p.requires ? { requires: p.requires } : {}) })),
    capability: capabilityOf(c), verified: c.verified,
  };
  if (c.notes !== undefined) def.notes = c.notes;
  if (c.attachTo !== undefined) def.attachTo = c.attachTo;
  return def;
}

export function findMap(maps: ControlMap[], title: string | null): ControlMap | null {
  if (title === null) return null;
  const t = title.toLowerCase();
  return maps.find(m => m.match.some(s => t.includes(s.toLowerCase()))) ?? null;
}

export function toReadoutDef(r: ReadoutEntry): ReadoutDef {
  const d: ReadoutDef = { id: r.id, label: r.label, format: r.format, group: r.group, verified: r.verified };
  if (r.notes !== undefined) d.notes = r.notes;
  if (r.alert !== undefined) d.alert = r.alert;
  return d;
}
