import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ReadoutEngine, parseFrequency, parseSquawk, squawkFromRaw } from '../../../src/server/readouts/readoutEngine';
import { MockSim } from '../../../src/server/sim/mockSim';
import { loadControlMaps } from '../../../src/server/config/controlMap';
import { runMiniRpn } from '../../../src/server/sim/miniRpn';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('radio input parsing', () => {
  it('frequencies', () => {
    expect(parseFrequency('121.8')).toBe(121_800);
    expect(parseFrequency('118.005')).toBe(118_005);
    expect(parseFrequency(' 136.990 ')).toBe(136_990);
    expect(parseFrequency('121')).toBe(121_000);
    for (const bad of ['117.9', '137.000', '121.8001', '121.802', 'abc', '']) expect(parseFrequency(bad)).toBeNull();
  });
  it('squawks', () => {
    expect(parseSquawk('7000')).toBe('7000');
    for (const bad of ['7800', '123', '12345', 'abcd']) expect(parseSquawk(bad)).toBeNull();
    expect(squawkFromRaw(7000)).toBe('7000');
    expect(squawkFromRaw(0x4721)).toBe('4721'); // BCD16
    expect(squawkFromRaw(42)).toBe('0042');
    expect(squawkFromRaw(-1)).toBeNull();
  });
});

describe('miniRpn', () => {
  it('swaps two L-vars and runs conditionals', () => {
    const vars = new Map<string, number>([['A', 1], ['B', 2]]);
    const get = (n: string) => vars.get(n) ?? 0, set = (n: string, v: number) => vars.set(n, v);
    runMiniRpn('(L:A) (L:B) (>L:A) (>L:B)', get, set);
    expect([vars.get('A'), vars.get('B')]).toEqual([2, 1]);
    runMiniRpn('(L:A) 2 == if{ 5 (>L:C) } els{ 6 (>L:C) }', get, set);
    expect(vars.get('C')).toBe(5);
    runMiniRpn('(L:A) 9 == if{ 5 (>L:D) } els{ 6 (>L:D) }', get, set);
    expect(vars.get('D')).toBe(6);
    runMiniRpn('3 4 + 2 * (>L:E, Number) (>K:IGNORED)', get, set);
    expect(vars.get('E')).toBe(14);
  });
});

describe('ReadoutEngine with the mock aircraft', () => {
  it('reads FCU values and drives COM1/transponder', async () => {
    const sim = new MockSim({ profile: 'full', route: null });
    const eng = new ReadoutEngine(sim, loadControlMaps());
    sim.start();
    expect(eng.view().defs.map(d => d.id)).toContain('fcu_alt');
    expect(eng.radio()).toMatchObject({ available: true, comActive: 118.7, comStandby: 121.8, squawk: '2000' });
    expect(eng.radioCommand({ action: 'setStandby', value: '124.475' })).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(eng.radio().comStandby).toBe(124.475);
    eng.radioCommand({ action: 'swap' });
    expect(eng.radio()).toMatchObject({ comActive: 124.475, comStandby: 118.7 });
    eng.radioCommand({ action: 'setSquawk', value: '4721' });
    expect(eng.radio().squawk).toBe('4721');
    expect(eng.radioCommand({ action: 'setSquawk', value: '9999' })).toMatchObject({ ok: false });
    await sim.execute('1 (>L:MOCK_MASTER_CAUTION)');
    expect(eng.view().values.master_caution).toBe(1);
    sim.disconnect();
    expect(eng.view().values.master_caution ?? null).toBeNull();
    expect(eng.radioCommand({ action: 'swap' })).toMatchObject({ ok: false });
    await sim.stop();
  });

  it('reports when an FCU window shows dashes or the managed dot', async () => {
    const sim = new MockSim({ profile: 'full', route: null });
    const eng = new ReadoutEngine(sim, loadControlMaps());
    sim.start();
    await sim.execute('0 (>L:MOCK_FCU_SPD_MANAGED)');
    expect(eng.view().display?.fcu_spd).toEqual({ dashes: false, dot: false });
    await sim.execute('1 (>L:MOCK_FCU_SPD_MANAGED)');
    expect(eng.view().display?.fcu_spd).toEqual({ dashes: true, dot: true });
    expect(eng.view().display?.fcu_alt).toBeUndefined(); // no dashes/dot reads mapped
    sim.disconnect();
    expect(eng.view().display?.fcu_spd?.dashes ?? false).toBe(false); // nothing stale left dashed
    await sim.stop();
  });
});
