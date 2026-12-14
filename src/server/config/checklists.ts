import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Telemetry } from '../../shared/types';

export type AutoCheck = { control: string; equals: string[] } | { telemetry: keyof Telemetry; min?: number; max?: number };
export interface ChecklistDef { id: string; title: string; items: { challenge: string; response: string; autoCheck?: AutoCheck }[] }

const telemetryKeys = { altFt: 1, hdgDeg: 1, iasKt: 1, vsFpm: 1, gsKt: 1, lat: 1, lon: 1, trackDeg: 1, aglFt: 1, onGround: 1, fuelKg: 1, gForce: 1 } satisfies Record<keyof Telemetry, 1>;
const TelemetryKey = z.enum(Object.keys(telemetryKeys) as [keyof Telemetry, ...(keyof Telemetry)[]]);

const controlCheck = z.object({
  control: z.string().min(1),
  equals: z.union([z.string(), z.array(z.string()).min(1)]).transform(v => (Array.isArray(v) ? v : [v])),
});
const telemetryCheck = z.object({ telemetry: TelemetryKey, min: z.number().optional(), max: z.number().optional() })
  .refine(v => v.min !== undefined || v.max !== undefined, { message: 'telemetry autoCheck needs min and/or max' });

const schema = z.array(z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  items: z.array(z.object({
    challenge: z.string(),
    response: z.string(),
    autoCheck: z.union([controlCheck, telemetryCheck]).optional(),
  })),
}));

export function loadChecklists(path = 'config/checklists/a380.yaml'): ChecklistDef[] {
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read checklists ${path}: ${(e as Error).message}`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const msg = r.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`Invalid checklists ${path}: ${msg}`);
  }
  const ids = new Set<string>();
  for (const l of r.data) {
    if (ids.has(l.id)) throw new Error(`Invalid checklists ${path}: duplicate checklist id "${l.id}"`);
    ids.add(l.id);
  }
  return r.data as ChecklistDef[];
}
