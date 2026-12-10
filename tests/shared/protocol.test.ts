import { describe, expect, it } from 'vitest';
import { applyServerMsg, parseClientMsg } from '../../src/shared/protocol';
import type { AppState } from '../../src/shared/types';

const baseState = (): AppState => ({
  sim: 'connected',
  aircraft: { title: 'A380', mapId: 'inibuilds-a380' },
  telemetry: { altFt: 1, hdgDeg: 2, iasKt: 3, vsFpm: 4, gsKt: 5, lat: 6, lon: 7, trackDeg: 8 },
  controls: { defs: [], states: {} },
  checklists: { activeId: null, lists: [] },
  route: { route: null, error: null, loading: false },
  clients: 1,
});

describe('parseClientMsg', () => {
  it('accepts setControl', () => {
    const raw = '{"type":"setControl","id":"gear","value":"UP"}';
    expect(parseClientMsg(raw)).toEqual({ type: 'setControl', id: 'gear', value: 'UP' });
  });
  it('rejects garbage', () => {
    expect(parseClientMsg('nope')).toBeNull();
    expect(parseClientMsg('{"type":"drop_tables"}')).toBeNull();
    expect(parseClientMsg('{"type":"tick","listId":"a","index":"x","ticked":true}')).toBeNull();
  });
});

describe('applyServerMsg', () => {
  it('snapshot replaces state', () => {
    const next = baseState();
    next.clients = 9;
    expect(applyServerMsg(null, { type: 'snapshot', state: next })).toEqual(next);
    expect(applyServerMsg(baseState(), { type: 'snapshot', state: next })).toEqual(next);
  });
  it('update merges top-level keys', () => {
    const s = baseState();
    const out = applyServerMsg(s, { type: 'update', partial: { sim: 'disconnected' } });
    expect(out?.sim).toBe('disconnected');
    expect(out?.telemetry).toEqual(s.telemetry);
  });
  it('update on null state returns null', () => {
    expect(applyServerMsg(null, { type: 'update', partial: { sim: 'disconnected' } })).toBeNull();
  });
});
