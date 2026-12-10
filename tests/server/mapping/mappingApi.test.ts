import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMappingApi } from '../../../src/server/mapping/mappingApi';
import { loadControlMaps } from '../../../src/server/config/controlMap';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rc-map-'));
  cpSync('config/aircraft', dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('mappingApi', () => {
  it('lists candidates from the candidates file', () => {
    const c = createMappingApi('config/aircraft').candidates();
    expect(Object.keys(c)).toContain('gear');
    expect(c.gear!.reads).toContain('(A:GEAR HANDLE POSITION, Bool)');
    expect(c.gear!.writes.length).toBeGreaterThan(0);
    expect(typeof c.gear!.notes).toBe('string');
  });

  it('save updates existing control and keeps file comments', () => {
    const api = createMappingApi(dir);
    const r = api.save({ mapFile: 'mock-a380.yaml', control: {
      id: 'gear', read: '(L:NEW_GEAR)', verified: true, notes: 'tested',
      positions: [{ value: 'UP', label: 'UP', raw: 0, set: '0 (>L:NEW_GEAR)' }, { value: 'DOWN', label: 'DOWN', raw: 1 }],
    } });
    expect(r).toEqual({ ok: true });
    const text = readFileSync(join(dir, 'mock-a380.yaml'), 'utf8');
    expect(text).toContain('# Mock aircraft for MockSim');
    const gear = loadControlMaps(dir).find(m => m.id === 'mock-a380')!.controls.find(c => c.id === 'gear')!;
    expect(gear.read).toBe('(L:NEW_GEAR)');
    expect(gear.verified).toBe(true);
    expect(gear.notes).toBe('tested');
    expect(gear.positions).toHaveLength(2);
    expect(gear.label).toBe('Landing gear');
    expect(readdirSync(dir).filter(f => f.includes('.tmp'))).toEqual([]);
  });

  it('save adds a new control', () => {
    const api = createMappingApi(dir);
    const r = api.save({ mapFile: 'mock-a380.yaml', control: {
      id: 'newthing', read: '(L:X)', verified: false,
      positions: [{ value: 'A', label: 'A', raw: 0 }, { value: 'B', label: 'B', raw: 1 }],
    } });
    expect(r).toEqual({ ok: true });
    const c = loadControlMaps(dir).find(m => m.id === 'mock-a380')!.controls.find(x => x.id === 'newthing')!;
    expect(c.read).toBe('(L:X)');
    expect(c.verified).toBe(false);
  });

  it('save rejects invalid entry and leaves file unchanged', () => {
    const api = createMappingApi(dir);
    const before = readFileSync(join(dir, 'mock-a380.yaml'), 'utf8');
    const r = api.save({ mapFile: 'mock-a380.yaml', control: { id: 'gear', verified: true, positions: [] } });
    expect(r.ok).toBe(false);
    const r2 = api.save({ mapFile: 'mock-a380.yaml', control: {
      id: 'gear', read: '(L:X)', verified: true,
      positions: [{ value: 'A', label: 'A' }, { value: 'A', label: 'A2' }],
    } });
    expect(r2.ok).toBe(false);
    expect(readFileSync(join(dir, 'mock-a380.yaml'), 'utf8')).toBe(before);
  });

  it('rejects unsafe map file names', () => {
    const api = createMappingApi(dir);
    writeFileSync(join(dir, 'x.candidates.yaml'), '{}');
    const control = { id: 'gear', read: '(L:X)', verified: true, positions: [{ value: 'A', label: 'A' }] };
    for (const mapFile of ['../mock-a380.yaml', '/etc/x.yaml', 'a/b.yaml', 'mock-a380.txt', 'x.candidates.yaml', '']) {
      expect(api.save({ mapFile, control }).ok).toBe(false);
    }
  });
});
