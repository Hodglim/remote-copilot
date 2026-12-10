import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseDocument, isSeq, isMap, type Document, type YAMLMap } from 'yaml';
import { z } from 'zod';
import { loadControlMaps, type ControlEntry, type ControlMap } from '../config/controlMap';
import type { Result } from '../../shared/types';

export interface Candidates { [controlId: string]: { reads: string[]; writes: string[]; notes?: string } }
export interface SaveRequest { mapFile: string; control: Pick<ControlEntry, 'id' | 'read' | 'positions' | 'verified' | 'notes'> }
export interface MappingApi {
  candidates(): Candidates;
  /** Edits the YAML Document in place (comments preserved), validates with loadControlMaps, restores on failure. */
  save(req: SaveRequest): Result;
  /** Freshly loaded control maps (used after a save to refresh the running engine). */
  maps(): ControlMap[];
}

const saveSchema = z.object({
  mapFile: z.string(),
  control: z.object({
    id: z.string().min(1),
    read: z.string().min(1).optional(),
    positions: z.array(z.object({
      value: z.string(),
      label: z.string(),
      raw: z.union([z.number(), z.tuple([z.number(), z.number()])]).optional(),
      set: z.string().optional(),
    })),
    verified: z.boolean(),
    notes: z.string().optional(),
  }),
});

const fail = (error: string): Result => ({ ok: false, error });

function safeMapFile(name: string): boolean {
  return /^[A-Za-z0-9._-]+\.yaml$/.test(name) && !name.includes('..') && !name.endsWith('.candidates.yaml');
}

export function createMappingApi(dir = 'config/aircraft'): MappingApi {
  return {
    candidates() {
      const out: Candidates = {};
      if (!existsSync(dir)) return out;
      for (const f of readdirSync(dir).filter(n => n.endsWith('.candidates.yaml')).sort()) {
        const raw = parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown> | null;
        for (const [id, v] of Object.entries(raw ?? {})) {
          const e = (v ?? {}) as { reads?: unknown; writes?: unknown; notes?: unknown };
          const strs = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
          out[id] = { reads: strs(e.reads), writes: strs(e.writes) };
          if (typeof e.notes === 'string' && e.notes) out[id]!.notes = e.notes;
        }
      }
      return out;
    },

    maps: () => loadControlMaps(dir),

    save(req) {
      const parsed = saveSchema.safeParse(req);
      if (!parsed.success) return fail(`Invalid request: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      const { mapFile, control } = parsed.data;
      if (!safeMapFile(mapFile)) return fail('mapFile must be a bare .yaml filename in the aircraft directory');
      const path = join(dir, mapFile);
      if (!existsSync(path)) return fail(`Map file "${mapFile}" not found`);

      const original = readFileSync(path, 'utf8');
      let doc: Document;
      try {
        doc = parseDocument(original);
        if (doc.errors.length) return fail(`Cannot parse ${mapFile}: ${doc.errors[0]!.message}`);
      } catch (e) {
        return fail(`Cannot parse ${mapFile}: ${(e as Error).message}`);
      }
      const seq = doc.get('controls');
      if (!isSeq(seq)) return fail(`${mapFile} has no controls list`);

      const positions = control.positions.map(p => {
        const o: Record<string, unknown> = { value: p.value, label: p.label };
        if (p.raw !== undefined) o.raw = p.raw;
        if (p.set !== undefined) o.set = p.set;
        return o;
      });
      const existing = seq.items.find((n): n is YAMLMap => isMap(n) && n.get('id') === control.id);
      if (existing) {
        if (control.read !== undefined) existing.set('read', control.read); else existing.delete('read');
        existing.set('positions', doc.createNode(positions));
        existing.set('verified', control.verified);
        if (control.notes !== undefined && control.notes !== '') existing.set('notes', control.notes); else existing.delete('notes');
      } else {
        const entry: Record<string, unknown> = {
          id: control.id, label: control.id, group: 'Unsorted',
          kind: positions.length === 2 ? 'toggle' : 'multi',
        };
        if (control.read !== undefined) entry.read = control.read;
        entry.positions = positions;
        entry.verified = control.verified;
        if (control.notes) entry.notes = control.notes;
        seq.add(doc.createNode(entry));
      }

      const tmp = `${path}.tmp-${process.pid}`;
      try {
        writeFileSync(tmp, doc.toString(), 'utf8');
        renameSync(tmp, path);
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        return fail(`Cannot write ${mapFile}: ${(e as Error).message}`);
      }
      try {
        loadControlMaps(dir);
      } catch (e) {
        writeFileSync(tmp, original, 'utf8');
        renameSync(tmp, path);
        return fail((e as Error).message);
      }
      return { ok: true };
    },
  };
}
