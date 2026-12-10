import { describe, it, expect } from 'vitest';
import { basename } from 'node:path';
import { findMap, loadControlMaps } from '../../../src/server/config/controlMap';
import { loadChecklists } from '../../../src/server/config/checklists';
import { createMappingApi } from '../../../src/server/mapping/mappingApi';
import { rawToValue } from '../../../src/server/controls/controlEngine';

const MUST_HAVE = ['gear', 'gear_actual', 'flaps', 'spoilers', 'spoilers_arm', 'autobrake', 'beacon', 'strobe', 'landing_lights', 'nose_light', 'turnoff_lights'];
const NICE_TO_HAVE = ['seatbelts', 'no_smoking', 'xpdr_tcas', 'apu_master', 'apu_start', 'apu_bleed', 'wing_anti_ice', 'eng_anti_ice'];

describe('inibuilds-a380.yaml', () => {
  const maps = loadControlMaps('config/aircraft');
  const real = maps.find(m => m.id === 'inibuilds-a380')!;
  const mock = maps.find(m => m.id === 'mock-a380')!;

  it('a380 map loads, has all must-have ids, ids match mock-a380', () => {
    expect(real).toBeTruthy();
    expect(basename(real.file, '.yaml')).toBe(real.id);
    const ids = real.controls.map(c => c.id);
    expect(ids).toEqual(expect.arrayContaining(MUST_HAVE));
    for (const id of MUST_HAVE) {
      const r = real.controls.find(c => c.id === id)!;
      const m = mock.controls.find(c => c.id === id)!;
      expect(m, `mock has ${id}`).toBeTruthy();
      expect(r.kind, id).toBe(m.kind);
      expect(r.display, id).toBe(m.display);
      expect(r.positions.map(p => p.value).sort(), id).toEqual(m.positions.map(p => p.value).sort());
    }
    expect(ids).not.toContain('seatbelts_mock');
    expect(ids).toEqual(expect.arrayContaining([...NICE_TO_HAVE, 'flaps_actual']));
  });

  it('cockpit-panel columns: Gear & Flaps | Lights | Cabin + Transponder | APU + Anti-ice', () => {
    expect(real.columns).toEqual([['Gear & Flaps'], ['Lights'], ['Cabin', 'Transponder'], ['APU', 'Anti-ice']]);
  });

  it('ground spoilers can only be armed with the speedbrake at RET', () => {
    const arm = real.controls.find(c => c.id === 'spoilers_arm')!;
    expect(arm.positions.find(p => p.value === 'ARMED')!.requires).toEqual({ control: 'spoilers', equals: ['RET'] });
    expect(arm.positions.find(p => p.value === 'DISARMED')!.requires).toBeUndefined();
  });

  it('labels fit on one row', () => {
    expect(real.controls.find(c => c.id === 'no_smoking')!.label).toBe('No smoking');
    expect(real.controls.find(c => c.id === 'eng_anti_ice')!.label).toBe('Engine anti-ice');
  });

  it('gear and flap readouts sit under their levers', () => {
    expect(real.controls.find(c => c.id === 'gear_actual')!.attachTo).toBe('gear');
    expect(real.controls.find(c => c.id === 'flaps_actual')!.attachTo).toBe('flaps');
  });

  it('has notes on every control', () => {
    for (const c of real.controls) expect(c.notes, c.id).toBeTruthy();
  });

  it('gear_actual matches the A380 scale measured in the cockpit (down = 0.01, up = 0)', () => {
    const g = real.controls.find(c => c.id === 'gear_actual')!;
    expect(rawToValue(g.positions, 0)).toBe('UP');
    expect(rawToValue(g.positions, 0.0099999998)).toBe('DOWN'); // 0.01 after float32 transfer
    expect(rawToValue(g.positions, 0.005)).toBe('TRANSIT');
    expect(rawToValue(g.positions, 0.0003)).toBe('TRANSIT');
    expect(rawToValue(g.positions, 1)).toBe('DOWN'); // still correct if the scale is ever fixed
  });

  it('speedbrake lever maps the five detents measured in the cockpit', () => {
    const s = real.controls.find(c => c.id === 'spoilers')!;
    expect(s.read).toBe('(L:INI_SPOILERS_HANDLE_POSITION)');
    expect(s.positions.map(p => p.value)).toEqual(['RET', '1', '2', '3', 'FULL']);
    const measured: [number, string][] = [[0, 'RET'], [0.2522888, '1'], [0.486633, '2'], [0.719451, '3'], [1, 'FULL']];
    for (const [raw, v] of measured) expect(rawToValue(s.positions, raw), String(raw)).toBe(v);
    expect(rawToValue(s.positions, 0.12)).toBeNull(); // between detents = unknown, not a guess
    // confirmation must come from the aircraft's own variable, never the one we write
    for (const p of s.positions) expect(p.set, p.value).not.toContain('INI_SPOILERS_HANDLE_POSITION');
  });

  it('ground spoilers arm is its own control, read from the aircraft variable', () => {
    const a = real.controls.find(c => c.id === 'spoilers_arm')!;
    expect(a.read).toBe('(L:INI_SPOILERS_ARMED)');
    expect(rawToValue(a.positions, 1)).toBe('ARMED');
    expect(rawToValue(a.positions, 0)).toBe('DISARMED');
    for (const p of a.positions) expect(p.set, p.value).not.toContain('INI_SPOILERS_ARMED');
  });

  it('autobrake is a read-only readout with the knob values measured in the cockpit', () => {
    const ab = real.controls.find(c => c.id === 'autobrake')!;
    expect(ab.read).toBe('(L:INI_AUTOBRAKE_LEVEL)');
    expect(ab.positions.every(p => !p.set)).toBe(true);
    expect(rawToValue(ab.positions, 5)).toBe('LO');
    expect(rawToValue(ab.positions, 6)).toBe('2');
    expect(rawToValue(ab.positions, 7)).toBe('3');
    expect(rawToValue(ab.positions, 8)).toBe('HI');
  });

  it('autobrake RTO is a push-button toggle that only presses when the state differs', () => {
    const rto = real.controls.find(c => c.id === 'autobrake_rto')!;
    expect(rto.kind).toBe('toggle');
    // state comes from the aircraft-derived level (4 = RTO armed), never from the variable we write
    expect(rto.read).toBe('(L:INI_AUTOBRAKE_LEVEL) 4 ==');
    expect(rawToValue(rto.positions, 1)).toBe('ARMED');
    expect(rawToValue(rto.positions, 0)).toBe('OFF');
    const on = rto.positions.find(p => p.value === 'ARMED')!.set!;
    const off = rto.positions.find(p => p.value === 'OFF')!.set!;
    expect(on).toBe('(L:INI_AUTOBRAKE_LEVEL) 4 != if{ 1 (>L:INI_AUTOBRAKE_ARMED_CMD) }');
    expect(off).toBe('(L:INI_AUTOBRAKE_LEVEL) 4 == if{ 1 (>L:INI_AUTOBRAKE_ARMED_CMD) }');
    for (const s of [on, off]) expect(s).not.toContain('>L:INI_AUTOBRAKE_LEVEL');
  });

  it('autobrake dial readout shows RTO when the aircraft reports level 4', () => {
    const ab = real.controls.find(c => c.id === 'autobrake')!;
    expect(rawToValue(ab.positions, 4)).toBe('RTO');
    expect(rawToValue(ab.positions, 0)).toBe('DISARM');
  });

  it('every A380 control has been confirmed in the cockpit (2026-12-10) and is marked verified', () => {
    for (const c of real.controls) expect(c.verified, c.id).toBe(true);
  });

  it('controls confirmed working in the cockpit are marked verified', () => {
    for (const id of ['gear', 'gear_actual', 'flaps', 'spoilers', 'spoilers_arm', 'beacon', 'strobe', 'landing_lights', 'nose_light', 'turnoff_lights']) {
      expect(real.controls.find(c => c.id === id)!.verified, id).toBe(true);
    }
  });

  it('flaps positions are exactly 0/1/2/3/FULL', () => {
    expect(real.controls.find(c => c.id === 'flaps')!.positions.map(p => p.value)).toEqual(['0', '1', '2', '3', 'FULL']);
  });

  it('every checklist autoCheck control and value exists in the real map', () => {
    for (const l of loadChecklists('config/checklists/a380.yaml')) for (const item of l.items) {
      const ac = item.autoCheck;
      if (!ac || !('control' in ac)) continue;
      const def = real.controls.find(c => c.id === ac.control);
      expect(def, `${l.id}: ${ac.control}`).toBeTruthy();
      for (const v of ac.equals) expect(def!.positions.map(p => p.value), `${ac.control}=${v}`).toContain(v);
    }
  });
});

describe('findMap with the shipped maps', () => {
  const maps = loadControlMaps('config/aircraft');
  it('picks mock-a380 for the mock title', () => {
    expect(findMap(maps, 'Mock A380')!.id).toBe('mock-a380');
  });
  it('picks inibuilds-a380 for the title MSFS reported for the real aircraft', () => {
    expect(findMap(maps, 'A380-800 EA Cabin')!.id).toBe('inibuilds-a380');
  });
});

describe('inibuilds-a380.candidates.yaml', () => {
  const cands = createMappingApi('config/aircraft').candidates();
  const real = loadControlMaps('config/aircraft').find(m => m.id === 'inibuilds-a380')!;

  it('has exactly the real map ids, each with candidates and notes', () => {
    expect(Object.keys(cands).sort()).toEqual(real.controls.map(c => c.id).sort());
    for (const [id, c] of Object.entries(cands)) {
      expect(c.reads.length + c.writes.length, id).toBeGreaterThan(0);
      expect(c.notes, id).toBeTruthy();
    }
  });

  it("the map's read and sets come from the candidates (best first)", () => {
    for (const c of real.controls) {
      const cand = cands[c.id]!;
      if (c.read) expect(cand.reads[0], c.id).toBe(c.read);
      for (const p of c.positions) if (p.set) expect(cand.writes, `${c.id}/${p.value}`).toContain(p.set);
    }
  });
});
