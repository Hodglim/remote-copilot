import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse, parseDocument, isSeq, isMap, type Document, type YAMLMap } from 'yaml';
import { z } from 'zod';
import { loadControlMaps, type ControlEntry, type ControlMap } from '../config/controlMap';
import type { Result } from '../../shared/types';
import { INVALID_RPN_MESSAGE, validRpn } from '../../shared/rpn';

export interface Candidates { [controlId: string]: { reads: string[]; writes: string[]; notes?: string } }
/** The editable part of a control entry, as the mapping page sees it. */
export type MappingEntry = Pick<ControlEntry, 'id' | 'read' | 'positions' | 'verified' | 'notes'>;
/**
 * Fields omitted from `control` keep their current value in an existing entry (read, notes, positions);
 * `read: null` / `notes: null` delete them. `verified` is always written.
 */
export interface SaveRequest {
  mapFile: string;
  control: { id: string; verified: boolean; read?: string | null; notes?: string | null; positions?: ControlEntry['positions'] };
}
export interface MappingApi {
  candidates(): Candidates;
  /** The current entry for a control: from the map `preferMapId` if it has it, else the first map that does. */
  entry(id: string, preferMapId: string | null): { mapFile: string; control: MappingEntry } | null;
  /** Edits the YAML Document in place (comments preserved), validates with loadControlMaps, restores on failure. */
  save(req: SaveRequest): Result;
  /** Freshly loaded control maps (used after a save to refresh the running engine). */
  maps(): ControlMap[];
}

const saveSchema = z.object({
  mapFile: z.string(),
  control: z.object({
    id: z.string().min(1),
    read: z.string().refine(validRpn, INVALID_RPN_MESSAGE).nullable().optional(),
    positions: z.array(z.object({
      value: z.string(),
      label: z.string(),
      raw: z.union([z.number(), z.tuple([z.number(), z.number()])]).optional(),
      set: z.string().refine(validRpn, INVALID_RPN_MESSAGE).optional(),
    })).optional(),
    verified: z.boolean(),
    notes: z.string().nullable().optional(),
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

    entry(id, preferMapId) {
      const maps = loadControlMaps(dir);
      const ordered = [...maps.filter(m => m.id === preferMapId), ...maps.filter(m => m.id !== preferMapId)];
      for (const m of ordered) {
        const c = m.controls.find(x => x.id === id);
        if (!c) continue;
        const control: MappingEntry = {
          id: c.id,
          ...(c.read !== undefined ? { read: c.read } : {}),
          positions: c.positions.map(p => ({ ...p })),
          verified: c.verified,
          ...(c.notes !== undefined ? { notes: c.notes } : {}),
        };
        return { mapFile: basename(m.file), control };
      }
      return null;
    },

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

      const positions = control.positions?.map(p => {
        const o: Record<string, unknown> = { value: p.value, label: p.label };
        if (p.raw !== undefined) o.raw = p.raw;
        if (p.set !== undefined) o.set = p.set;
        return o;
      });
      const existing = seq.items.find((n): n is YAMLMap => isMap(n) && n.get('id') === control.id);
      if (existing) {
        // Omitted (undefined) fields are left exactly as they are in the file.
        if (control.read === null) existing.delete('read');
        else if (control.read !== undefined) existing.set('read', control.read);
        if (positions !== undefined) existing.set('positions', doc.createNode(positions));
        existing.set('verified', control.verified);
        if (control.notes === null || control.notes === '') existing.delete('notes');
        else if (control.notes !== undefined) existing.set('notes', control.notes);
      } else {
        const entry: Record<string, unknown> = {
          id: control.id, label: control.id, group: 'Unsorted',
          kind: positions?.length === 2 ? 'toggle' : 'multi',
        };
        if (typeof control.read === 'string') entry.read = control.read;
        if (positions !== undefined) entry.positions = positions; // missing positions fails validation below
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
