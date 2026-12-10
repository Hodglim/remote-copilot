// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { ControlsPanel } from '../../src/web/components/ControlsPanel';
import type { AppState, ControlDef, ControlState } from '../../src/shared/types';

const onOff = [{ value: 'OFF', label: 'OFF', settable: true }, { value: 'ON', label: 'ON', settable: true }];
const lever: ControlDef = {
  id: 'gear', label: 'Landing gear', group: 'Gear & Flaps', kind: 'toggle', display: 'switch',
  positions: [{ value: 'UP', label: 'UP', settable: true }, { value: 'DOWN', label: 'DOWN', settable: true }],
  capability: 'full', verified: true,
};
const gearPos: ControlDef = {
  id: 'gear_actual', label: 'Gear position', group: 'Gear & Flaps', kind: 'multi', display: 'indicator',
  positions: ['UP', 'DOWN', 'TRANSIT'].map(v => ({ value: v, label: v, settable: false })),
  capability: 'readOnly', verified: true, attachTo: 'gear',
};
const autobrake: ControlDef = {
  id: 'autobrake', label: 'Autobrake', group: 'Gear & Flaps', kind: 'multi', display: 'switch',
  positions: ['DISARM', 'LO'].map(v => ({ value: v, label: v, settable: false })),
  capability: 'readOnly', verified: true,
};
const beacon: ControlDef = { id: 'beacon', label: 'Beacon', group: 'Lights', kind: 'toggle', display: 'switch', positions: onOff, capability: 'full', verified: true };
const strobe: ControlDef = { id: 'strobe', label: 'Strobe', group: 'Lights', kind: 'toggle', display: 'switch', positions: onOff, capability: 'full', verified: true };

function remount(el: HTMLElement, states: Record<string, ControlState>, opts: { live?: boolean; defs?: ControlDef[]; columns?: string[][] } = {}) {
  const state: AppState = {
    sim: 'connected', aircraft: { title: 'A380', mapId: 'x' }, telemetry: null,
    controls: { defs: opts.defs ?? [lever, gearPos, autobrake, beacon, strobe], states, ...(opts.columns ? { columns: opts.columns } : {}) },
    checklists: { activeId: null, lists: [] }, route: { route: null, error: null, loading: false }, clients: 1,
  };
  // act() flushes Preact effects synchronously so tests don't depend on deferred real-timer flushes.
  act(() => { render(<ControlsPanel state={state} live={opts.live ?? true} send={() => {}} lastError={null} />, el); });
  return el;
}
const mount = (states: Record<string, ControlState>, opts?: Parameters<typeof remount>[2]) => remount(document.createElement('div'), states, opts);
const st = (id: string, value: string | null): ControlState => ({ id, value, status: 'idle' });

describe('ControlsPanel board', () => {
  it('is one panel (one border level) with groups as titled sections, no per-control cards', () => {
    const el = mount({});
    expect(el.querySelectorAll('.panel').length).toBe(1);
    expect([...el.querySelectorAll('.ctl-group-title')].map(t => t.textContent)).toEqual(['Gear & Flaps', 'Lights']);
    expect(el.querySelector('[data-control="beacon"]')!.classList.contains('ctl-item')).toBe(true);
  });

  const def = (id: string, group: string): ControlDef => ({ id, label: id, group, kind: 'toggle', display: 'switch', positions: onOff, capability: 'full', verified: true });
  const cols = (columns?: string[][]) => [...mount({}, { defs: [def('a', 'A'), def('b', 'B'), def('c', 'C'), def('d', 'D')], columns }).querySelectorAll('.ctl-col')]
    .map(c => [...c.querySelectorAll('.ctl-group-title')].map(t => t.textContent));

  it('stacks groups into the columns the control map gives, in order', () => {
    expect(cols([['C', 'A'], ['D'], ['B']])).toEqual([['C', 'A'], ['D'], ['B']]);
  });
  it('groups the columns leave out go in a final column (never hidden)', () => {
    expect(cols([['B']])).toEqual([['B'], ['A', 'C', 'D']]);
  });
  it('without columns, each group gets its own column in file order', () => {
    expect(cols(undefined)).toEqual([['A'], ['B'], ['C'], ['D']]);
  });
});

describe('ControlsPanel rows and colour', () => {
  it('a control is a compact row: label plus its buttons', () => {
    const row = mount({ gear: st('gear', 'DOWN') }).querySelector('[data-control="gear"]')!;
    expect(row.querySelector('.ctl-label')!.textContent).toBe('Landing gear');
    expect(row.querySelectorAll('button').length).toBe(2);
  });

  it('green is reserved for on/active states; a selected OFF is a quiet fill', () => {
    const el = mount({ beacon: st('beacon', 'ON'), strobe: st('strobe', 'OFF') });
    const on = el.querySelector('[data-control="beacon"] button.active')!;
    const off = el.querySelector('[data-control="strobe"] button.active')!;
    expect(on.textContent).toBe('ON');
    expect(on.classList.contains('sel-on')).toBe(true);
    expect(off.textContent).toBe('OFF');
    expect(off.classList.contains('sel-neutral')).toBe(true);
    expect(off.classList.contains('sel-on')).toBe(false);
  });
});

describe('ControlsPanel readouts', () => {
  it('an attached readout is a status line under its control, not a separate row or buttons', () => {
    const el = mount({ gear: st('gear', 'DOWN'), gear_actual: st('gear_actual', 'TRANSIT') });
    const s = el.querySelector('[data-control="gear"] .ctl-status[data-control="gear_actual"]')!;
    expect(s).not.toBeNull();
    expect(s.querySelector('.readout-value')!.textContent).toBe('TRANSIT');
    expect(s.querySelectorAll('button').length).toBe(0);
    expect(el.querySelectorAll('.ctl-item[data-control="gear_actual"]').length).toBe(0);
  });

  it('a readout shows a dash when unknown, or when not live even if a value was read', () => {
    expect(mount({ gear_actual: st('gear_actual', null) }).querySelector('[data-control="gear_actual"] .readout-value')!.textContent).toBe('—');
    expect(mount({ gear_actual: st('gear_actual', 'DOWN') }, { live: false }).querySelector('[data-control="gear_actual"] .readout-value')!.textContent).toBe('—');
  });

  it('a standalone readout is a row with its value as text', () => {
    const row = mount({ autobrake: st('autobrake', 'DISARM') }).querySelector('[data-control="autobrake"]')!;
    expect(row.classList.contains('ctl-readout')).toBe(true);
    expect(row.querySelector('.readout-value')!.textContent).toBe('DISARM');
    expect(row.querySelectorAll('button').length).toBe(0);
  });

  it('a readout attached to a control that is not present is still shown (never hidden)', () => {
    const el = mount({ gear_actual: st('gear_actual', 'UP') }, { defs: [gearPos, beacon] });
    expect(el.querySelector('[data-control="gear_actual"] .readout-value')!.textContent).toBe('UP');
  });
});

describe('ControlsPanel unknown badge debounce', () => {
  afterEach(() => vi.useRealTimers());

  it('does not flash "State unknown" for a brief in-between value, but never lights a position', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: st('gear', null) });
    const row = () => el.querySelector('[data-control="gear"]')!;
    expect(row().querySelector('.badge-unknown')).toBeNull();
    expect(row().querySelectorAll('button.active').length).toBe(0);
    await vi.advanceTimersByTimeAsync(800);
    expect(row().querySelector('.badge-unknown')).not.toBeNull();
  });

  it('a quick confirmation never flashes the "…" waiting text (the pulsing target shows it instead)', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: { id: 'gear', value: 'UP', status: 'pending', target: 'DOWN' } });
    expect(el.querySelector('[data-control="gear"] .badge-pending')).toBeNull();
    expect(el.querySelector('[data-control="gear"] button.target')!.textContent).toBe('DOWN');
    await vi.advanceTimersByTimeAsync(300);
    remount(el, { gear: st('gear', 'DOWN') });
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector('[data-control="gear"] .badge-pending')).toBeNull();
  });

  it('a slow confirmation does show the waiting text', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: { id: 'gear', value: 'UP', status: 'pending', target: 'DOWN' } });
    await vi.advanceTimersByTimeAsync(800);
    expect(el.querySelector('[data-control="gear"] .badge-pending')).not.toBeNull();
  });

  it('a value that resolves quickly never shows the badge', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: st('gear', null) });
    await vi.advanceTimersByTimeAsync(300);
    remount(el, { gear: st('gear', 'UP') });
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector('[data-control="gear"] .badge-unknown')).toBeNull();
    expect(el.querySelector('[data-control="gear"] button.active')!.textContent).toBe('UP');
  });
});
