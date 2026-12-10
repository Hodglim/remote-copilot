// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'preact';
import { ControlsPanel } from '../../src/web/components/ControlsPanel';
import type { AppState, ControlDef, ControlState } from '../../src/shared/types';

const indicator: ControlDef = {
  id: 'gear_actual', label: 'Gear position', group: 'Gear & Flaps', kind: 'multi', display: 'indicator',
  positions: [
    { value: 'UP', label: 'UP', settable: false },
    { value: 'DOWN', label: 'DOWN', settable: false },
    { value: 'TRANSIT', label: 'TRANSIT', settable: false },
  ],
  capability: 'readOnly', verified: false,
};
const lever: ControlDef = {
  id: 'gear', label: 'Landing gear', group: 'Gear & Flaps', kind: 'toggle', display: 'switch',
  positions: [{ value: 'UP', label: 'UP', settable: true }, { value: 'DOWN', label: 'DOWN', settable: true }],
  capability: 'full', verified: false,
};

function remount(el: HTMLElement, states: Record<string, ControlState>, live = true) {
  const state: AppState = {
    sim: 'connected', aircraft: { title: 'A380', mapId: 'x' }, telemetry: null,
    controls: { defs: [lever, indicator], states }, checklists: { activeId: null, lists: [] },
    route: { route: null, error: null, loading: false }, clients: 1,
  };
  render(<ControlsPanel state={state} live={live} send={() => {}} lastError={null} />, el);
  return el;
}
function mount(states: Record<string, ControlState>, live = true) {
  return remount(document.createElement('div'), states, live);
}

describe('ControlsPanel unknown badge debounce', () => {
  afterEach(() => vi.useRealTimers());

  it('does not flash "State unknown" for a brief in-between value, but never lights a position', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: { id: 'gear', value: null, status: 'idle' } });
    const card = () => el.querySelector('[data-control="gear"]')!;
    expect(card().querySelector('.badge-unknown')).toBeNull();
    expect(card().querySelectorAll('button.active').length).toBe(0);
    await vi.advanceTimersByTimeAsync(800);
    expect(card().querySelector('.badge-unknown')).not.toBeNull();
  });

  it('a value that resolves quickly never shows the badge', async () => {
    vi.useFakeTimers();
    const el = mount({ gear: { id: 'gear', value: null, status: 'idle' } });
    await vi.advanceTimersByTimeAsync(300);
    remount(el, { gear: { id: 'gear', value: 'UP', status: 'idle' } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector('[data-control="gear"] .badge-unknown')).toBeNull();
    expect(el.querySelector('[data-control="gear"] button.active')!.textContent).toBe('UP');
  });
});

describe('ControlsPanel readouts', () => {
  it('renders an indicator as a single current-value readout, not option lamps or buttons', () => {
    const el = mount({ gear_actual: { id: 'gear_actual', value: 'DOWN', status: 'idle' } });
    const card = el.querySelector('[data-control="gear_actual"]')!;
    expect(card.classList.contains('ctl-readout')).toBe(true);
    expect(card.querySelectorAll('button').length).toBe(0);
    expect(card.querySelector('.readout-value')!.textContent).toBe('DOWN');
    expect(card.textContent).not.toContain('TRANSIT');
    expect(card.textContent?.toLowerCase()).toContain('readout');
  });

  it('shows a dash when the readout value is unknown', () => {
    const el = mount({ gear_actual: { id: 'gear_actual', value: null, status: 'idle' } });
    const v = el.querySelector('[data-control="gear_actual"] .readout-value')!;
    expect(v.textContent).toBe('—');
    expect(v.classList.contains('unknown')).toBe(true);
  });

  it('shows a dash when not live even if a value was read', () => {
    const el = mount({ gear_actual: { id: 'gear_actual', value: 'DOWN', status: 'idle' } }, false);
    expect(el.querySelector('[data-control="gear_actual"] .readout-value')!.textContent).toBe('—');
  });

  it('keeps operable controls as buttons with the switch style', () => {
    const el = mount({ gear: { id: 'gear', value: 'DOWN', status: 'idle' } });
    const card = el.querySelector('[data-control="gear"]')!;
    expect(card.classList.contains('ctl-readout')).toBe(false);
    expect(card.querySelectorAll('button').length).toBe(2);
  });
});
