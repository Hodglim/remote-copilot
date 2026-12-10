import { describe, it, expect, vi } from 'vitest';
import { ChecklistEngine, type Lookup } from '../../../src/server/checklists/checklistEngine';
import type { ChecklistDef } from '../../../src/server/config/checklists';
import type { Telemetry } from '../../../src/shared/types';

const mk = (id: string, n: number, autoCheck?: ChecklistDef['items'][number]['autoCheck']): ChecklistDef => ({
  id, title: id.toUpperCase(),
  items: Array.from({ length: n }, (_, i) => ({ challenge: `c${i}`, response: `r${i}`, ...(autoCheck && i === 0 ? { autoCheck } : {}) })),
});
const lookup = (controls: Record<string, string> = {}, tel: Partial<Telemetry> | null = null): Lookup => ({
  control: id => controls[id] ?? null,
  telemetry: () => (tel ? (tel as Telemetry) : null),
});

describe('ChecklistEngine', () => {
  it('tick and complete advances to next list', () => {
    const e = new ChecklistEngine([mk('a', 2), mk('b', 1), mk('c', 1)], lookup());
    expect(e.view().activeId).toBe('a');
    const changed = vi.fn(); e.on('changed', changed);
    expect(e.tick('a', 0, true)).toEqual({ ok: true });
    expect(e.view().activeId).toBe('a');
    e.tick('a', 1, true);
    const v = e.view();
    expect(v.lists[0]!.complete).toBe(true);
    expect(v.activeId).toBe('b');
    e.tick('c', 0, true); // non-active list does not change active
    expect(e.view().activeId).toBe('b');
    e.tick('b', 0, true); // wraps/ends
    expect(e.view().activeId).toBeNull();
    expect(changed).toHaveBeenCalledTimes(4);
    e.tick('a', 0, false);
    expect(e.view().lists[0]!.complete).toBe(false);
    expect(e.view().activeId).toBeNull();
  });

  it('wraps to earlier incomplete list', () => {
    const e = new ChecklistEngine([mk('a', 1), mk('b', 1)], lookup());
    e.activate('b');
    e.tick('b', 0, true);
    expect(e.view().activeId).toBe('a');
  });

  it('auto match/mismatch for control', () => {
    const e = new ChecklistEngine([mk('a', 1, { control: 'gear', equals: ['DOWN'] })], lookup({ gear: 'DOWN' }));
    expect(e.view().lists[0]!.items[0]!.auto).toBe('match');
    const e2 = new ChecklistEngine([mk('a', 1, { control: 'gear', equals: ['DOWN'] })], lookup({ gear: 'UP' }));
    expect(e2.view().lists[0]!.items[0]!.auto).toBe('mismatch');
  });

  it('autoCheck on unknown control is none', () => {
    const e = new ChecklistEngine([mk('a', 2, { control: 'gear', equals: ['DOWN'] })], lookup());
    expect(e.view().lists[0]!.items.map(i => i.auto)).toEqual(['none', 'none']);
  });

  it('telemetry autoCheck uses min/max', () => {
    const def = mk('a', 1, { telemetry: 'altFt', min: 1000, max: 2000 });
    const auto = (alt: number | null) =>
      new ChecklistEngine([def], lookup({}, alt === null ? null : { altFt: alt })).view().lists[0]!.items[0]!.auto;
    expect(auto(1000)).toBe('match');
    expect(auto(2000)).toBe('match');
    expect(auto(999)).toBe('mismatch');
    expect(auto(2001)).toBe('mismatch');
    expect(auto(null)).toBe('none');
    const minOnly = new ChecklistEngine([mk('a', 1, { telemetry: 'iasKt', min: 100 })], lookup({}, { iasKt: 50 }));
    expect(minOnly.view().lists[0]!.items[0]!.auto).toBe('mismatch');
  });

  it('tick out of range returns error', () => {
    const e = new ChecklistEngine([mk('a', 2)], lookup());
    const changed = vi.fn(); e.on('changed', changed);
    for (const i of [2, -1, 0.5, NaN]) expect(e.tick('a', i, true).ok).toBe(false);
    expect(e.tick('zzz', 0, true).ok).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('activate rejects unknown and emits', () => {
    const e = new ChecklistEngine([mk('a', 1), mk('b', 1)], lookup());
    const changed = vi.fn(); e.on('changed', changed);
    expect(e.activate('x').ok).toBe(false);
    expect(e.activate('b')).toEqual({ ok: true });
    expect(e.view().activeId).toBe('b');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('reset clears ticks and activates first', () => {
    const e = new ChecklistEngine([mk('a', 1), mk('b', 1)], lookup());
    e.tick('a', 0, true); e.tick('b', 0, true);
    const changed = vi.fn(); e.on('changed', changed);
    e.reset();
    const v = e.view();
    expect(v.activeId).toBe('a');
    expect(v.lists.every(l => !l.complete && l.items.every(i => !i.ticked))).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('view returns fresh objects', () => {
    const e = new ChecklistEngine([mk('a', 1)], lookup());
    const v = e.view(); v.lists[0]!.items[0]!.ticked = true;
    expect(e.view().lists[0]!.items[0]!.ticked).toBe(false);
  });
});
