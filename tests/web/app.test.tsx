// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render } from 'preact';
import { App } from '../../src/web/App';
import type { Store } from '../../src/web/store';
import type { AppState } from '../../src/shared/types';

const state: AppState = {
  sim: 'connected', aircraft: { title: null, mapId: null },
  telemetry: { altFt: 34000, hdgDeg: 112, iasKt: 287, vsFpm: 0, gsKt: 498, lat: 0, lon: 0, trackDeg: 0 },
  controls: { defs: [], states: {} }, checklists: { activeId: null, lists: [] },
  route: { route: null, error: null, loading: false }, clients: 2,
};
const mk = (online: boolean): Store => ({ state, online, lastError: null, mappingValues: {}, send() {}, subscribe: () => () => {} });
const html = (online: boolean) => {
  const el = document.createElement('div');
  render(<App store={mk(online)} />, el);
  return el;
};

describe('App when link is lost', () => {
  it('online shows live telemetry and connected', () => {
    const el = html(true);
    expect(el.textContent).toContain('34,000');
    expect(el.textContent).toContain('SIM CONNECTED');
  });
  it('offline hides telemetry, sim status and client count', () => {
    const el = html(false);
    expect(el.textContent).not.toContain('34,000');
    expect(el.textContent).not.toContain('SIM CONNECTED');
    expect(el.textContent).not.toContain('2 connected');
    expect(el.textContent).toContain('LINK LOST');
    expect(el.textContent).toContain('reconnecting');
    expect(el.querySelectorAll('.tele-value')[0]?.textContent).toBe('—');
  });
});

describe('mapping route', () => {
  it('renders the mapping page with warning and disabled Fire when not live', () => {
    location.hash = '#/mapping';
    const el = html(false);
    location.hash = '';
    expect(el.textContent).toContain('Writes go straight to the sim.');
    expect((el.querySelector('button.fire') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('PM panels', () => {
  // jsdom has no ResizeObserver; the map creates one once effects run.
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };
  const pm: AppState = {
    ...state,
    cues: [{ seq: 3, at: 0, kind: 'call', text: 'Positive climb', detail: 'Gear UP on PF command' }],
    briefing: { v1: 140, vr: 145, v2: 150, vapp: null, f: null, s: null, gd: null, minimumsFt: null, transAltFt: 6000, transLevelFt: null },
    radio: { available: true, verified: false, comActive: 118.7, comStandby: 121.8, squawk: '2000' },
    readouts: { defs: [{ id: 'fcu_alt', label: 'ALT', format: 'altitude', group: 'FCU', verified: false }], values: { fcu_alt: 35000 } },
  };
  const render2 = () => {
    const el = document.createElement('div');
    render(<App store={{ state: pm, online: true, lastError: null, mappingValues: {}, send() {}, subscribe: () => () => {} }} />, el);
    return el;
  };
  it('shows the latest cue and the FCU mirror', () => {
    const el = render2();
    expect(el.querySelector('.cue-text')?.textContent).toBe('Positive climb');
    expect(el.querySelector('.fcu-val')?.textContent).toBe('35,000');
  });
  it('switches to the briefing and comms tabs', async () => {
    const el = render2();
    (el.querySelectorAll('.side-tab')[1] as HTMLButtonElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect((el.querySelector('input[aria-label="V1"]') as HTMLInputElement).value).toBe('140');
    (el.querySelectorAll('.side-tab')[2] as HTMLButtonElement).click();
    await new Promise(r => setTimeout(r, 0));
    expect(el.textContent).toContain('118.700');
    expect(el.textContent).toContain('unverified');
    expect(el.textContent).toContain('Prepare for landing');
    expect(el.textContent).not.toContain('PF calls');
  });
});
