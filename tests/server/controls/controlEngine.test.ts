import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ControlEngine, rawToValue } from '../../../src/server/controls/controlEngine';
import { loadControlMaps } from '../../../src/server/config/controlMap';
import type { PositionDef } from '../../../src/server/config/controlMap';
import { MockSim, type MockOptions } from '../../../src/server/sim/mockSim';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const maps = loadControlMaps('config/aircraft');

function setup(opts: MockOptions = {}) {
  const sim = new MockSim({ tickMs: 250, ...opts });
  const engine = new ControlEngine(sim, maps);
  const changed = vi.fn();
  engine.on('changed', changed);
  sim.start();
  return { sim, engine, changed };
}

describe('rawToValue', () => {
  const toggle: PositionDef[] = [
    { value: 'UP', label: 'UP', raw: 0 },
    { value: 'DOWN', label: 'DOWN', raw: 1 },
  ];
  const ranged: PositionDef[] = [
    { value: 'UP', label: 'UP', raw: [0, 0.01] },
    { value: 'DOWN', label: 'DOWN', raw: [0.99, 1] },
    { value: 'TRANSIT', label: 'TRANSIT', raw: [0.01, 0.99] },
  ];

  it('matches exact raw within tolerance', () => {
    expect(rawToValue(toggle, 0.99999)).toBe('DOWN');
    expect(rawToValue(toggle, 1.0009)).toBe('DOWN');
    expect(rawToValue(toggle, 0)).toBe('UP');
  });

  it('matches inclusive ranges, first match wins', () => {
    expect(rawToValue(ranged, 0.5)).toBe('TRANSIT');
    expect(rawToValue(ranged, 0.01)).toBe('UP');
    expect(rawToValue(ranged, 0.99)).toBe('DOWN');
    expect(rawToValue(ranged, 1)).toBe('DOWN');
  });

  it('returns null when unmatched', () => {
    expect(rawToValue(toggle, 0.5)).toBeNull();
    expect(rawToValue(toggle, 1.002)).toBeNull();
    expect(rawToValue(ranged, 2)).toBeNull();
    expect(rawToValue([{ value: 'X', label: 'X', set: '1 (>L:X)' }], 1)).toBeNull();
  });
});

describe('ControlEngine', () => {
  it('loads the map for the sim aircraft and reads initial values', () => {
    const { engine } = setup();
    expect(engine.mapId()).toBe('mock-a380');
    expect(engine.defs().map(d => d.id)).toContain('beacon');
    expect(engine.states().beacon).toEqual({ id: 'beacon', value: 'OFF', status: 'idle' });
    expect(engine.valueOf('flaps')).toBe('0');
    expect(engine.valueOf('nope')).toBeNull();
  });

  it('confirms when sim reflects target', () => {
    const { engine, changed } = setup({ writeDelayMs: 200 });
    changed.mockClear();
    expect(engine.command('beacon', 'ON')).toEqual({ ok: true });
    expect(engine.states().beacon).toEqual({ id: 'beacon', value: 'OFF', status: 'pending', target: 'ON' });
    expect(changed).toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(engine.states().beacon).toEqual({ id: 'beacon', value: 'ON', status: 'idle' });
    // no stray timeout later
    vi.advanceTimersByTime(2000);
    expect(engine.states().beacon!.status).toBe('idle');
  });

  it('fails after timeout when write dropped', () => {
    const { engine } = setup({ dropWritesMatching: /BEACON/ });
    engine.command('beacon', 'ON');
    vi.advanceTimersByTime(999);
    expect(engine.states().beacon!.status).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(engine.states().beacon!.status).toBe('failed');
    expect(engine.states().beacon!.value).toBe('OFF');
  });

  it('failed clears to idle on next command', () => {
    const { engine } = setup({ dropWritesMatching: /BEACON/ });
    engine.command('beacon', 'ON');
    vi.advanceTimersByTime(1000);
    expect(engine.states().beacon!.status).toBe('failed');
    engine.command('beacon', 'ON');
    expect(engine.states().beacon!.status).toBe('pending');
  });

  it('failed clears to idle on next read change', () => {
    const { sim, engine } = setup({ dropWritesMatching: /1 \(>L:MOCK_BEACON/ });
    engine.command('beacon', 'ON');
    vi.advanceTimersByTime(1000);
    expect(engine.states().beacon!.status).toBe('failed');
    // cockpit changes it via a write that is not dropped
    void sim.execute('1.0 (>L:MOCK_BEACON)');
    expect(engine.states().beacon).toEqual({ id: 'beacon', value: 'ON', status: 'idle' });
  });

  it('second command replaces pending target and timer', () => {
    const { engine } = setup({ writeDelayMs: 800 });
    engine.command('flaps', '1');
    vi.advanceTimersByTime(500);
    engine.command('flaps', '2');
    expect(engine.states().flaps!.target).toBe('2');
    vi.advanceTimersByTime(600); // t=1100
    expect(engine.states().flaps!.status).not.toBe('failed');
    expect(engine.states().flaps!.status).toBe('pending');
    vi.advanceTimersByTime(200); // t=1300
    expect(engine.states().flaps).toEqual({ id: 'flaps', value: '2', status: 'idle' });
    vi.advanceTimersByTime(2000);
    expect(engine.states().flaps!.status).toBe('idle');
  });

  it('cockpit change updates state without command', async () => {
    const { sim, engine, changed } = setup();
    changed.mockClear();
    await sim.execute('3 (>L:MOCK_FLAPS)');
    expect(engine.valueOf('flaps')).toBe('3');
    expect(engine.states().flaps!.status).toBe('idle');
    expect(changed).toHaveBeenCalled();
  });

  it('maps unmatched raw values to null (unknown)', async () => {
    const { sim, engine } = setup();
    await sim.execute('7 (>L:MOCK_FLAPS)');
    expect(engine.valueOf('flaps')).toBeNull();
  });

  it('write-only control never reports a value', () => {
    const { engine } = setup();
    const def = engine.defs().find(d => d.id === 'seatbelts_mock')!;
    expect(def.capability).toBe('writeOnly');
    expect(engine.states().seatbelts_mock).toEqual({ id: 'seatbelts_mock', value: null, status: 'idle' });
    expect(engine.command('seatbelts_mock', 'ON')).toEqual({ ok: true });
    expect(engine.states().seatbelts_mock).toEqual({ id: 'seatbelts_mock', value: null, status: 'idle' });
    vi.advanceTimersByTime(2000);
    expect(engine.states().seatbelts_mock).toEqual({ id: 'seatbelts_mock', value: null, status: 'idle' });
  });

  it('rejects unknown ids, read-only controls and unsettable positions', () => {
    const { engine } = setup();
    expect(engine.command('nope', 'ON')).toEqual({ ok: false, error: expect.stringContaining('nope') });
    const ro = engine.command('gear_actual', 'DOWN');
    expect(ro.ok).toBe(false);
    expect(engine.command('beacon', 'BLINK')).toEqual({ ok: false, error: expect.stringContaining('BLINK') });
    expect(engine.states().beacon!.status).toBe('idle');
  });

  it('rejects positions without set on a full control', () => {
    const custom = maps.map(m => ({
      ...m,
      controls: m.controls.map(c => c.id === 'strobe'
        ? { ...c, positions: c.positions.map(p => p.value === 'AUTO' ? { value: p.value, label: p.label, raw: p.raw } : p) }
        : c),
    }));
    const sim = new MockSim({ tickMs: 250 });
    const engine = new ControlEngine(sim, custom);
    sim.start();
    expect(engine.defs().find(d => d.id === 'strobe')!.capability).toBe('full');
    const r = engine.command('strobe', 'AUTO');
    expect(r.ok).toBe(false);
    expect(engine.states().strobe!.status).toBe('idle');
    expect(engine.command('strobe', 'ON')).toEqual({ ok: true });
  });

  it('rejects commands and clears pending when sim disconnects', () => {
    const { sim, engine, changed } = setup({ dropWritesMatching: /BEACON/ });
    engine.command('beacon', 'ON');
    expect(engine.states().beacon!.status).toBe('pending');
    changed.mockClear();
    sim.disconnect();
    expect(changed).toHaveBeenCalled();
    expect(engine.command('beacon', 'ON')).toEqual({ ok: false, error: 'Sim not connected' });
    expect(engine.command('flaps', '1')).toEqual({ ok: false, error: 'Sim not connected' });
    for (const s of Object.values(engine.states())) {
      expect(s.status).toBe('idle');
      expect(s.value).toBeNull();
      expect(s.target).toBeUndefined();
    }
    vi.advanceTimersByTime(2000);
    expect(Object.values(engine.states()).every(s => s.status === 'idle')).toBe(true);
  });

  it('reads values again after reconnect', () => {
    const { sim, engine } = setup();
    engine.command('beacon', 'ON');
    sim.disconnect();
    expect(engine.valueOf('beacon')).toBeNull();
    sim.reconnect();
    expect(engine.valueOf('beacon')).toBe('ON');
    expect(engine.command('beacon', 'OFF')).toEqual({ ok: true });
  });

  it('switching aircraft clears states', () => {
    const { sim, engine } = setup({ dropWritesMatching: /BEACON/ });
    engine.command('beacon', 'ON');
    sim.emit('aircraft', 'Some Cessna');
    expect(engine.mapId()).toBeNull();
    expect(engine.defs()).toEqual([]);
    expect(engine.states()).toEqual({});
    expect(engine.command('beacon', 'ON')).toEqual({ ok: false, error: 'No control map for Some Cessna' });
    vi.advanceTimersByTime(2000); // stale timer must not resurrect state
    expect(engine.states()).toEqual({});
  });

  it('rejects commands before the sim connects and when aircraft is unknown', () => {
    const sim = new MockSim({ tickMs: 250 });
    const engine = new ControlEngine(sim, maps);
    expect(engine.command('beacon', 'ON')).toEqual({ ok: false, error: 'Sim not connected' });
    sim.start();
    sim.emit('aircraft', null);
    expect(engine.mapId()).toBeNull();
    expect(engine.command('beacon', 'ON')).toEqual({ ok: false, error: 'No control map for <unknown aircraft>' });
  });

  it('switching back to a known aircraft shows values again, not null', async () => {
    const { sim, engine } = setup();
    await sim.execute('2 (>L:MOCK_FLAPS)');
    sim.emit('aircraft', 'Some Cessna');
    sim.emit('aircraft', 'Mock A380');
    expect(engine.mapId()).toBe('mock-a380');
    expect(engine.valueOf('flaps')).toBe('2');
    expect(engine.valueOf('beacon')).toBe('OFF');
  });

  it('reloading the same aircraft keeps values from the raw cache', async () => {
    const { sim, engine } = setup();
    await sim.execute('3 (>L:MOCK_FLAPS)');
    sim.emit('aircraft', 'Mock A380');
    expect(engine.valueOf('flaps')).toBe('3');
    expect(engine.valueOf('gear')).toBe('UP');
  });

  it("'unknown' from the sim makes reading controls unknown until a fresh value arrives", async () => {
    const { sim, engine, changed } = setup();
    await sim.execute('3 (>L:MOCK_FLAPS)');
    expect(engine.valueOf('flaps')).toBe('3');
    changed.mockClear();
    sim.emit('unknown', ['(L:MOCK_FLAPS)', '(L:MOCK_GEAR)']);
    expect(engine.valueOf('flaps')).toBeNull();
    expect(engine.valueOf('gear')).toBeNull();
    expect(engine.valueOf('beacon')).toBe('OFF'); // not in the list: untouched
    expect(changed).toHaveBeenCalled();
    // A same-aircraft reload must not resurrect the stale raw value.
    sim.emit('aircraft', 'Mock A380');
    expect(engine.valueOf('flaps')).toBeNull();
    sim.emit('value', '(L:MOCK_FLAPS)', 2);
    expect(engine.valueOf('flaps')).toBe('2');
  });

  it("'unknown' keeps a pending command pending (value unknown) and it still confirms", () => {
    const { sim, engine } = setup({ writeDelayMs: 100 });
    expect(engine.command('flaps', '2')).toEqual({ ok: true });
    sim.emit('unknown', ['(L:MOCK_FLAPS)']);
    expect(engine.states().flaps).toEqual({ id: 'flaps', value: null, status: 'pending', target: '2' });
    vi.advanceTimersByTime(100);
    expect(engine.states().flaps).toEqual({ id: 'flaps', value: '2', status: 'idle' });
  });

  it('setMaps re-derives defs for the current aircraft and emits changed', () => {
    const { engine, changed } = setup();
    const m = structuredClone(maps);
    const mock = m.find(x => x.id === 'mock-a380')!;
    mock.controls = mock.controls.filter(c => c.id !== 'beacon');
    changed.mockClear();
    engine.setMaps(m);
    expect(engine.defs().map(d => d.id)).not.toContain('beacon');
    expect(engine.valueOf('flaps')).toBe('0');
    expect(changed).toHaveBeenCalled();
  });
});

describe('ControlEngine position interlocks (requires)', () => {
  it('refuses to arm ground spoilers unless the speedbrake reads RET, with a clear reason', async () => {
    const { sim, engine } = setup();
    await sim.execute('2 (>L:MOCK_SPOILERS)'); // speedbrake lever at detent 2
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.valueOf('spoilers')).toBe('2');
    const r = engine.command('spoilers_arm', 'ARMED');
    expect(r).toEqual({ ok: false, error: 'Ground spoilers ARMED needs Speedbrake at RET' });
    expect(engine.states().spoilers_arm!.status).toBe('idle'); // nothing was sent
  });

  it('allows arming once the speedbrake reads RET', async () => {
    const { engine } = setup();
    expect(engine.valueOf('spoilers')).toBe('RET');
    expect(engine.command('spoilers_arm', 'ARMED')).toEqual({ ok: true });
  });

  it('refuses when the required control is unknown (never guesses)', async () => {
    const { sim, engine } = setup();
    await sim.execute('7 (>L:MOCK_SPOILERS)'); // matches no detent → unknown
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.valueOf('spoilers')).toBeNull();
    expect(engine.command('spoilers_arm', 'ARMED').ok).toBe(false);
  });

  it('positions without a requirement are unaffected', async () => {
    const { sim, engine } = setup();
    await sim.execute('2 (>L:MOCK_SPOILERS)');
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.command('spoilers_arm', 'DISARMED')).toEqual({ ok: true });
  });
});
