import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capabilityOf, findMap, loadControlMaps, toDef, type ControlEntry, type ControlMap } from '../../../src/server/config/controlMap';

function dirWith(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), 'rc-'));
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  return d;
}
const entry = (o: Partial<ControlEntry>): ControlEntry => ({
  id: 'x', label: 'X', group: 'G', kind: 'toggle', display: 'switch', positions: [{ value: 'A', label: 'A' }],
  confirmTimeoutMs: 1000, verified: false, ...o,
});

describe('capabilityOf', () => {
  it('full when read and all positions settable', () => {
    expect(capabilityOf(entry({ read: '(L:A)', positions: [{ value: 'A', label: 'A', set: '0 (>L:A)' }, { value: 'B', label: 'B', set: '1 (>L:A)' }] }))).toBe('full');
  });
  it('readOnly when read and no set', () => {
    expect(capabilityOf(entry({ read: '(L:A)' }))).toBe('readOnly');
  });
  it('writeOnly when no read but set', () => {
    expect(capabilityOf(entry({ positions: [{ value: 'A', label: 'A', set: '0 (>L:A)' }] }))).toBe('writeOnly');
  });
});

describe('toDef', () => {
  it('maps settable and does not leak RPN', () => {
    const d = toDef(entry({ read: '(L:A)', positions: [{ value: 'A', label: 'A', raw: 0, set: '0 (>L:A)' }, { value: 'B', label: 'B' }] }));
    expect(d.positions).toEqual([{ value: 'A', label: 'A', settable: true }, { value: 'B', label: 'B', settable: false }]);
    expect(JSON.stringify(d)).not.toContain('L:A');
    expect(d.capability).toBe('full');
  });
});

const good = `
id: m
match: ["Foo"]
controls:
  - id: c1
    label: C1
    group: G
    kind: toggle
    read: "(L:C1)"
    positions:
      - { value: "OFF", label: Off, raw: 0, set: "0 (>L:C1)" }
      - { value: "ON", label: On, raw: 1, set: "1 (>L:C1)" }
`;

describe('loadControlMaps', () => {
  it('loads with defaults and skips candidates files', () => {
    const d = dirWith({ 'a.yaml': good, 'a.candidates.yaml': 'garbage: [' });
    const maps = loadControlMaps(d);
    expect(maps).toHaveLength(1);
    const c = maps[0]!.controls[0]!;
    expect(c.display).toBe('switch');
    expect(c.confirmTimeoutMs).toBe(1000);
    expect(c.verified).toBe(false);
    expect(maps[0]!.file).toContain('a.yaml');
  });
  it('rejects control with neither read nor any set', () => {
    const d = dirWith({ 'bad.yaml': good.replace('    read: "(L:C1)"\n', '').replace(/, set: "[^"]*"/g, '') });
    expect(() => loadControlMaps(d)).toThrow(/bad\.yaml/);
    expect(() => loadControlMaps(d)).toThrow(/c1/);
  });
  it('rejects duplicate control ids', () => {
    const dup = good + good.split('controls:\n')[1];
    const d = dirWith({ 'dup.yaml': dup });
    expect(() => loadControlMaps(d)).toThrow(/duplicate.*c1/i);
  });
  it('rejects duplicate position values', () => {
    const d = dirWith({ 'dp.yaml': good.replace('value: "ON"', 'value: "OFF"') });
    expect(() => loadControlMaps(d)).toThrow(/duplicate.*OFF/i);
  });
  it('rejects an empty or blank match string (it would claim every aircraft)', () => {
    expect(() => loadControlMaps(dirWith({ 'e.yaml': good.replace('match: ["Foo"]', 'match: ["Foo", ""]') }))).toThrow(/e\.yaml.*match/);
    expect(() => loadControlMaps(dirWith({ 'w.yaml': good.replace('match: ["Foo"]', 'match: ["  "]') }))).toThrow(/w\.yaml.*match/);
  });
  it('rejects an empty match list', () => {
    expect(() => loadControlMaps(dirWith({ 'n.yaml': good.replace('match: ["Foo"]', 'match: []') }))).toThrow(/n\.yaml.*match/);
  });
});

describe('findMap', () => {
  const maps: ControlMap[] = [{ id: 'm', match: ['a380'], controls: [], file: 'm.yaml' }];
  it('matches title case-insensitively', () => {
    expect(findMap(maps, 'iniBuilds A380-800 Airliner')).toBe(maps[0]);
  });
  it('returns null for null or non-matching title', () => {
    expect(findMap(maps, null)).toBeNull();
    expect(findMap(maps, 'Cessna')).toBeNull();
  });
});

describe('mock-a380.yaml', () => {
  const map = loadControlMaps('config/aircraft').find(m => m.id === 'mock-a380')!;
  const get = (id: string) => map.controls.find(c => c.id === id)!;
  it('loads with expected controls', () => {
    expect(map.controls.map(c => c.id)).toEqual(expect.arrayContaining(
      ['gear', 'gear_actual', 'flaps', 'spoilers', 'spoilers_arm', 'autobrake', 'beacon', 'strobe', 'landing_lights', 'nose_light', 'turnoff_lights', 'seatbelts_mock']));
  });
  it('gear_actual is read-only indicator with ranges', () => {
    const g = get('gear_actual');
    expect(g.display).toBe('indicator');
    expect(capabilityOf(g)).toBe('readOnly');
    expect(g.positions.map(p => [p.value, p.raw])).toEqual([['UP', [0, 0.01]], ['DOWN', [0.99, 1]], ['TRANSIT', [0.01, 0.99]]]);
  });
  it('flaps, autobrake, strobe, nose_light values', () => {
    expect(get('flaps').positions.map(p => p.value)).toEqual(['0', '1', '2', '3', 'FULL']);
    expect(get('flaps').positions[4]!.raw).toBe(4);
    expect(get('autobrake').positions.map(p => p.value)).toEqual(['DISARM', 'LO', '2', '3', 'HI', 'RTO']);
    expect(get('strobe').positions.map(p => p.value)).toEqual(['OFF', 'AUTO', 'ON']);
    expect(get('nose_light').positions.map(p => p.value)).toEqual(['OFF', 'TAXI', 'TO']);
  });
  it('seatbelts_mock is write-only', () => {
    expect(capabilityOf(get('seatbelts_mock'))).toBe('writeOnly');
  });
});
