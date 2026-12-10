// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { MappingPage } from '../../src/web/components/MappingPage';
import type { Store } from '../../src/web/store';
import type { AppState } from '../../src/shared/types';

const state = (mapId: string | null): AppState => ({
  sim: 'connected', aircraft: { title: 'X', mapId },
  telemetry: null,
  controls: { defs: [], states: {} }, checklists: { activeId: null, lists: [] },
  route: { route: null, error: null, loading: false }, clients: 1,
});
const mk = (mapId: string | null): Store => ({ state: state(mapId), online: true, lastError: null, mappingValues: {}, send() {}, subscribe: () => () => {} });

const GEAR = {
  mapFile: 'inibuilds-a380.yaml',
  control: {
    id: 'gear', read: '(A:GEAR HANDLE POSITION, Bool)', verified: false, notes: 'existing notes',
    positions: [{ value: 'UP', label: 'Up', raw: 0, set: '(>K:GEAR_UP)' }, { value: 'TRANSIT', label: 'T', raw: [0.01, 0.99] }],
  },
};

type Call = { url: string; init?: RequestInit };
function mockFetch(calls: Call[]) {
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === '/api/mapping/candidates') return json(200, { gear: { reads: [], writes: [] }, brandnew: { reads: [], writes: [], notes: 'cand notes' } });
    if (url === '/api/mapping/control/gear') return json(200, GEAR);
    if (url.startsWith('/api/mapping/control/')) return json(404, { ok: false, error: 'none' });
    if (url === '/api/mapping/save') return json(200, { ok: true });
    return json(404, {});
  });
}
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };

async function choose(el: HTMLElement, id: string) {
  const sel = el.querySelector('select') as HTMLSelectElement;
  await act(async () => {
    sel.value = id;
    sel.dispatchEvent(new Event('change'));
  });
  await settle();
}
const inputs = (el: HTMLElement, ph: string) => [...el.querySelectorAll<HTMLInputElement>(`input[placeholder="${ph}"]`)].map(i => i.value);
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find(b => b.textContent === text)!;

afterEach(() => { vi.unstubAllGlobals(); });

describe('MappingPage', () => {
  it('prefills the form from the current entry and saves every field back', async () => {
    const calls: Call[] = [];
    mockFetch(calls);
    const el = document.createElement('div');
    await act(async () => { render(<MappingPage store={mk('inibuilds-a380')} live={false} />, el); });
    await settle();
    await choose(el, 'gear');
    expect(calls.some(c => c.url === '/api/mapping/control/gear')).toBe(true);
    expect(el.textContent).toContain('Chosen read: (A:GEAR HANDLE POSITION, Bool)');
    expect(inputs(el, 'value')).toEqual(['UP', 'TRANSIT']);
    expect(inputs(el, 'raw (n or min,max)')).toEqual(['0', '0.01,0.99']);
    expect(inputs(el, 'set (RPN)')).toEqual(['(>K:GEAR_UP)', '']);
    expect((el.querySelector('label input.map-rpn') as HTMLInputElement).value).toBe('existing notes');
    await act(async () => { button(el, 'Save verified').click(); });
    await settle();
    const save = calls.find(c => c.url === '/api/mapping/save')!;
    expect(JSON.parse(save.init!.body as string)).toEqual({
      mapFile: 'inibuilds-a380.yaml',
      control: {
        id: 'gear', read: '(A:GEAR HANDLE POSITION, Bool)', verified: true, notes: 'existing notes',
        positions: [{ value: 'UP', label: 'Up', raw: 0, set: '(>K:GEAR_UP)' }, { value: 'TRANSIT', label: 'T', raw: [0.01, 0.99] }],
      },
    });
  });

  it('a control without an entry starts empty with candidate notes', async () => {
    const calls: Call[] = [];
    mockFetch(calls);
    const el = document.createElement('div');
    await act(async () => { render(<MappingPage store={mk('inibuilds-a380')} live={false} />, el); });
    await settle();
    await choose(el, 'brandnew');
    expect(el.textContent).toContain('Chosen read: (none)');
    expect(inputs(el, 'value')).toEqual(['']);
    expect((el.querySelector('label input.map-rpn') as HTMLInputElement).value).toBe('cand notes');
  });

  it('initialises the map file from the snapshot mapId when it arrives after mount', async () => {
    mockFetch([]);
    const el = document.createElement('div');
    await act(async () => { render(<MappingPage store={mk(null)} live={false} />, el); });
    await settle();
    await act(async () => { render(<MappingPage store={mk('mock-a380')} live={false} />, el); });
    const mapFile = [...el.querySelectorAll('label')].find(l => l.textContent?.startsWith('Map file'))!.querySelector('input')!;
    expect(mapFile.value).toBe('mock-a380.yaml');
  });
});
