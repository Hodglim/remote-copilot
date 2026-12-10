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
