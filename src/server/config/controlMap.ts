import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Capability, ControlDef, ControlKind, Requirement } from '../../shared/types';

export interface PositionDef { value: string; label: string; raw?: number | [number, number]; set?: string; requires?: Requirement }
export interface ControlEntry {
  id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  read?: string; positions: PositionDef[]; confirmTimeoutMs: number; verified: boolean; notes?: string;
  /** Readout shown as a status line under this control id. */
  attachTo?: string;
}
export interface ControlMap {
  id: string; match: string[]; controls: ControlEntry[]; file: string;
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
    return { ...r.data, controls: r.data.controls as ControlEntry[], file };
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
