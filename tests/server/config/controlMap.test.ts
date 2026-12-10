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
  it('columns is optional and loads as columns of group names', () => {
    expect(loadControlMaps(dirWith({ 'a.yaml': good }))[0]!.columns).toBeUndefined();
    const m = loadControlMaps(dirWith({ 'l.yaml': good + 'columns:\n  - [G]\n' }))[0]!;
    expect(m.columns).toEqual([['G']]);
  });
  it('rejects columns naming a group no control uses', () => {
    expect(() => loadControlMaps(dirWith({ 'u.yaml': good + 'columns:\n  - [G, Nope]\n' }))).toThrow(/u\.yaml.*columns.*Nope/);
  });
  it('rejects columns listing a group twice', () => {
    expect(() => loadControlMaps(dirWith({ 't.yaml': good + 'columns:\n  - [G]\n  - [G]\n' }))).toThrow(/t\.yaml.*columns.*G/);
  });

  const withReadout = (attachTo: string) => good + `  - id: c1_pos
    label: C1 position
    group: G
    kind: toggle
    display: indicator
    attachTo: ${attachTo}
    read: "(L:C1P)"
    positions:
      - { value: "OFF", label: Off, raw: 0 }
`;
  it('attachTo links a readout to a control and reaches the dashboard def', () => {
    const m = loadControlMaps(dirWith({ 'r.yaml': withReadout('c1') }))[0]!;
    const c = m.controls.find(x => x.id === 'c1_pos')!;
    expect(c.attachTo).toBe('c1');
    expect(toDef(c).attachTo).toBe('c1');
    expect(toDef(m.controls.find(x => x.id === 'c1')!).attachTo).toBeUndefined();
  });
  it('rejects attachTo naming a control that does not exist', () => {
    expect(() => loadControlMaps(dirWith({ 'x.yaml': withReadout('nope') }))).toThrow(/x\.yaml.*c1_pos.*attachTo.*nope/);
  });
  const withReq = (control: string, value: string) => good.replace(
    '      - { value: "ON", label: On, raw: 1, set: "1 (>L:C1)" }',
    `      - { value: "ON", label: On, raw: 1, set: "1 (>L:C1)", requires: { control: ${control}, equals: [${value}] } }`,
  );
  it('a position can require another control to be in given positions (reaches the dashboard def)', () => {
    const m = loadControlMaps(dirWith({ 'q.yaml': withReq('c1', 'OFF') }))[0]!;
    const on = m.controls[0]!.positions.find(p => p.value === 'ON')!;
    expect(on.requires).toEqual({ control: 'c1', equals: ['OFF'] });
    expect(toDef(m.controls[0]!).positions.find(p => p.value === 'ON')!.requires).toEqual({ control: 'c1', equals: ['OFF'] });
  });
  it('rejects requires naming an unknown control or position', () => {
    expect(() => loadControlMaps(dirWith({ 'qc.yaml': withReq('nope', 'OFF') }))).toThrow(/qc\.yaml.*c1.*requires.*nope/);
    expect(() => loadControlMaps(dirWith({ 'qv.yaml': withReq('c1', 'MAYBE') }))).toThrow(/qv\.yaml.*c1.*requires.*MAYBE/);
  });
  it('rejects attachTo pointing at itself', () => {
    expect(() => loadControlMaps(dirWith({ 's.yaml': withReadout('c1_pos') }))).toThrow(/s\.yaml.*c1_pos.*attachTo/);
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
