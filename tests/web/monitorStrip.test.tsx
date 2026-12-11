// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render } from 'preact';
import { MonitorStrip } from '../../src/web/components/MonitorStrip';
import type { AppState, ReadoutsState } from '../../src/shared/types';

const fcu = (readouts: ReadoutsState) => {
  const state = {
    sim: 'connected', aircraft: { title: null, mapId: null },
    telemetry: { altFt: 34000, hdgDeg: 112, iasKt: 287, vsFpm: 0, gsKt: 498, lat: 0, lon: 0, trackDeg: 0 },
    controls: { defs: [], states: {} }, checklists: { activeId: null, lists: [] },
    route: { route: null, error: null, loading: false }, clients: 1, readouts,
  } as AppState;
  const el = document.createElement('div');
  render(<MonitorStrip state={state} live />, el);
  return Object.fromEntries([...el.querySelectorAll('.fcu-item')].map(i => [
    i.querySelector('.fcu-label')!.textContent, i.querySelector('.fcu-val')!.textContent,
  ]));
};
const defs: ReadoutsState['defs'] = [
  { id: 'fcu_spd', label: 'SPD', format: 'speed', group: 'FCU', verified: true },
  { id: 'fcu_alt', label: 'ALT', format: 'altitude', group: 'FCU', verified: true },
  { id: 'fcu_vs', label: 'V/S', format: 'vs', group: 'FCU', verified: true },
];
const values = { fcu_spd: 298, fcu_alt: 35000, fcu_vs: 0 };

describe('FCU strip', () => {
  it('shows the numbers when selected', () => {
    expect(fcu({ defs, values, display: { fcu_spd: { dashes: false, dot: false } } }))
      .toEqual({ SPD: '298', ALT: '35,000', 'V/S': '0' });
  });
  it('shows dashes and the managed dot like the FCU', () => {
    expect(fcu({ defs, values, display: {
      fcu_spd: { dashes: true, dot: true }, fcu_alt: { dashes: false, dot: true }, fcu_vs: { dashes: true, dot: false },
    } })).toEqual({ SPD: '---•', ALT: '35,000•', 'V/S': '-----' });
  });
});
