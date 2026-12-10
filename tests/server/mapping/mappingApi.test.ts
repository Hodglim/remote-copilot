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
  it('entry returns the full current entry, preferring the given map id', () => {
    const api = createMappingApi(dir);
    expect(api.entry('gear', 'mock-a380')).toEqual({
      mapFile: 'mock-a380.yaml',
      control: {
        id: 'gear', read: '(L:MOCK_GEAR)', verified: false,
        positions: [{ value: 'UP', label: 'UP', raw: 0, set: '0 (>L:MOCK_GEAR)' }, { value: 'DOWN', label: 'DOWN', raw: 1, set: '1 (>L:MOCK_GEAR)' }],
      },
    });
    const ini = api.entry('gear', 'inibuilds-a380')!;
    expect(ini.mapFile).toBe('inibuilds-a380.yaml');
    expect(ini.control.notes).toContain('K-events');
    expect(ini.control.positions[0]).toEqual({ value: 'UP', label: 'UP', raw: 0, set: '(>K:GEAR_UP)' });
    expect(api.entry('gear', null)?.control.id).toBe('gear');
    expect(api.entry('no-such-control', 'mock-a380')).toBeNull();
  });

  it('save keeps read and notes when they are omitted', () => {
    const api = createMappingApi(dir);
    expect(api.save({ mapFile: 'inibuilds-a380.yaml', control: {
      id: 'gear', verified: true,
      positions: [{ value: 'UP', label: 'UP', raw: 0, set: '(>K:GEAR_UP)' }, { value: 'DOWN', label: 'DOWN', raw: 1, set: '(>K:GEAR_DOWN)' }],
    } })).toEqual({ ok: true });
    const gear = createMappingApi(dir).entry('gear', 'inibuilds-a380')!.control;
    expect(gear.read).toBe('(A:GEAR HANDLE POSITION, Bool)');
    expect(gear.notes).toContain('K-events');
    expect(gear.verified).toBe(true);
  });

  it('save keeps positions when omitted, and deletes read/notes on explicit null', () => {
    const api = createMappingApi(dir);
    expect(api.save({ mapFile: 'inibuilds-a380.yaml', control: { id: 'gear', verified: false, read: null, notes: null } })).toEqual({ ok: true });
    const gear = api.entry('gear', 'inibuilds-a380')!.control;
    expect(gear.read).toBeUndefined();
    expect(gear.notes).toBeUndefined();
    expect(gear.positions).toHaveLength(2);
    expect(gear.positions[1]!.set).toBe('(>K:GEAR_DOWN)');
  });

  it('save rejects read/set RPNs that fail validRpn and leaves the file unchanged', () => {
    const api = createMappingApi(dir);
    const before = readFileSync(join(dir, 'mock-a380.yaml'), 'utf8');
    const pos = (set: string) => [{ value: 'A', label: 'A', raw: 0, set }];
    for (const control of [
      { id: 'gear', verified: true, read: '(L:é)', positions: pos('1 (>L:X)') },
      { id: 'gear', verified: true, read: 'x'.repeat(1001), positions: pos('1 (>L:X)') },
      { id: 'gear', verified: true, read: '(L:X)', positions: pos('1 (>L:☃)') },
      { id: 'gear', verified: true, read: '(L:X)', positions: pos('') },
    ]) {
      const r = api.save({ mapFile: 'mock-a380.yaml', control });
      expect(r.ok, JSON.stringify(control).slice(0, 60)).toBe(false);
    }
    expect(readFileSync(join(dir, 'mock-a380.yaml'), 'utf8')).toBe(before);
  });
});
