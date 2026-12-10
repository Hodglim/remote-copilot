import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MockSim } from '../../../src/server/sim/mockSim';
import type { Route, Telemetry } from '../../../src/shared/types';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const route: Route = {
  origin: { ident: 'AAA', lat: 51, lon: 0 },
  destination: { ident: 'BBB', lat: 51, lon: 2 },
  fixes: [{ ident: 'AAA', lat: 51, lon: 0 }, { ident: 'F1', lat: 51, lon: 1 }, { ident: 'BBB', lat: 51, lon: 2 }],
  fetchedAt: '2026-01-01T00:00:00Z',
};

describe('MockSim', () => {
  it('emits connected and aircraft on start', () => {
    const sim = new MockSim();
    const status = vi.fn(); const aircraft = vi.fn();
    sim.on('status', status); sim.on('aircraft', aircraft);
    sim.start();
    expect(status).toHaveBeenCalledWith('connected');
    expect(aircraft).toHaveBeenCalledWith('Mock A380');
    void sim.stop();
  });

  it('execute sets L-var and emits value for watched rpn', async () => {
    const sim = new MockSim(); sim.start();
    const values: [string, number][] = [];
    sim.on('value', (r, v) => values.push([r, v]));
    sim.watch('owner1', ['(L:MOCK_BEACON)']);
    expect(values).toEqual([['(L:MOCK_BEACON)', 0]]);
    await sim.execute('1 (>L:MOCK_BEACON)');
    expect(values.at(-1)).toEqual(['(L:MOCK_BEACON)', 1]);
    await sim.stop();
  });

  it('normalises units so (L:X, Number) shares the var', async () => {
    const sim = new MockSim(); sim.start();
    const values: [string, number][] = [];
    sim.on('value', (r, v) => values.push([r, v]));
    sim.watch('o', ['(L:MOCK_X, Number)']);
    await sim.execute('3 (>L:MOCK_X)');
    expect(values.at(-1)).toEqual(['(L:MOCK_X, Number)', 3]);
    await sim.stop();
  });

  it('watch union across owners', async () => {
    const sim = new MockSim(); sim.start();
    const values: [string, number][] = [];
    sim.on('value', (r, v) => values.push([r, v]));
    sim.watch('owner1', ['(L:MOCK_A)']);
    sim.watch('owner2', ['(L:MOCK_A)']);
    sim.watch('owner1', []);
    values.length = 0;
    await sim.execute('1 (>L:MOCK_A)');
    expect(values).toEqual([['(L:MOCK_A)', 1]]);
    sim.watch('owner2', []);
    values.length = 0;
    await sim.execute('0 (>L:MOCK_A)');
    expect(values).toEqual([]);
    await sim.stop();
  });

  it('ignores unrecognised rpns', async () => {
    const sim = new MockSim(); sim.start();
    const values = vi.fn(); sim.on('value', values);
    sim.watch('o', ['(A:FOO, Feet)']);
    await sim.execute('garbage');
    expect(values).not.toHaveBeenCalled();
    await sim.stop();
  });

  it('writeDelayMs delays the write', async () => {
    const sim = new MockSim({ writeDelayMs: 500 }); sim.start();
    const values: number[] = [];
    sim.on('value', (_r, v) => values.push(v));
    sim.watch('o', ['(L:MOCK_F)']);
    const p = sim.execute('2 (>L:MOCK_F)');
    await vi.advanceTimersByTimeAsync(499);
    expect(values).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(values).toEqual([0, 2]);
    await sim.stop();
  });

  it('dropWritesMatching ignores write', async () => {
    const sim = new MockSim({ dropWritesMatching: /FLAPS/ }); sim.start();
    const values: number[] = [];
    sim.on('value', (_r, v) => values.push(v));
    sim.watch('o', ['(L:MOCK_FLAPS)']);
    await sim.execute('2 (>L:MOCK_FLAPS)');
    expect(values).toEqual([0]);
    await sim.stop();
  });

  it('execute rejects when disconnected', async () => {
    const sim = new MockSim(); sim.start();
    const status = vi.fn(); sim.on('status', status);
    sim.disconnect();
    expect(status).toHaveBeenCalledWith('disconnected');
    await expect(sim.execute('1 (>L:MOCK_BEACON)')).rejects.toThrow();
    sim.reconnect();
    expect(status).toHaveBeenLastCalledWith('connected');
    await expect(sim.execute('1 (>L:MOCK_BEACON)')).resolves.toBeUndefined();
    await sim.stop();
  });

  it('MOCK_GEAR_ACTUAL follows MOCK_GEAR over 8 s', async () => {
    const sim = new MockSim(); sim.start();
    const values: number[] = [];
    sim.on('value', (r, v) => { if (r === '(L:MOCK_GEAR_ACTUAL)') values.push(v); });
    sim.watch('o', ['(L:MOCK_GEAR_ACTUAL)']);
    await sim.execute('1 (>L:MOCK_GEAR)');
    await vi.advanceTimersByTimeAsync(4000);
    const mid = values.at(-1)!;
    expect(mid).toBeGreaterThan(0.01); expect(mid).toBeLessThan(0.99);
    await vi.advanceTimersByTimeAsync(4500);
    expect(values.at(-1)).toBe(1);
    await sim.execute('0 (>L:MOCK_GEAR)');
    await vi.advanceTimersByTimeAsync(9000);
    expect(values.at(-1)).toBe(0);
    await sim.stop();
  });

  it('telemetry advances toward next fix', async () => {
    const sim = new MockSim({ route, tickMs: 250 }); sim.start();
    const t: Telemetry[] = [];
    sim.on('telemetry', (x) => t.push(x));
    await vi.advanceTimersByTimeAsync(250);
    await vi.advanceTimersByTimeAsync(10_000);
    const first = t[0]!, last = t.at(-1)!;
    expect(first.gsKt).toBe(450); expect(first.altFt).toBe(35000);
    expect(last.lon).toBeGreaterThan(first.lon);
    expect(last.lon).toBeLessThan(1);
    expect(Math.abs(last.trackDeg - 90)).toBeLessThan(2);
    await sim.stop();
  });

  it('circles with no route and stop() clears timers', async () => {
    const sim = new MockSim(); sim.start();
    const t: Telemetry[] = [];
    sim.on('telemetry', (x) => t.push(x));
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.length).toBe(4);
    expect(Math.abs(t[0]!.lat - 51.47)).toBeLessThan(0.5);
    await sim.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('R8: watch emits current value for rpns newly added to that owner even if already in the union', async () => {
    const sim = new MockSim(); sim.start();
    sim.watch('A', ['(L:MOCK_R8)']);
    await sim.execute('7 (>L:MOCK_R8)');
    const values: [string, number][] = [];
    sim.on('value', (r, v) => values.push([r, v]));
    sim.watch('B', ['(L:MOCK_R8)']);
    expect(values).toEqual([['(L:MOCK_R8)', 7]]);
    values.length = 0;
    sim.watch('B', ['(L:MOCK_R8)']);
    expect(values).toEqual([]);
    await sim.stop();
  });
});
