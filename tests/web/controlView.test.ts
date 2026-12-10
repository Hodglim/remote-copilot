import { describe, it, expect } from 'vitest';
import { controlView } from '../../src/web/logic/controlView';
import type { ControlDef, ControlState } from '../../src/shared/types';

const def = (over: Partial<ControlDef> = {}): ControlDef => ({
  id: 'gear', label: 'Gear', group: 'G', kind: 'toggle', display: 'switch', capability: 'full', verified: true,
  positions: [{ value: 'UP', label: 'UP', settable: true }, { value: 'DOWN', label: 'DOWN', settable: true }],
  ...over,
});
const st = (over: Partial<ControlState> = {}): ControlState => ({ id: 'gear', value: 'UP', status: 'idle', ...over });
const active = (v: ReturnType<typeof controlView>) => v.positions.filter((p) => p.active).map((p) => p.value);

describe('controlView', () => {
  it('active follows read value not target', () => {
    const v = controlView(def(), st({ status: 'pending', target: 'DOWN' }), true);
    expect(active(v)).toEqual(['UP']);
    expect(v.badge).toBe('pending');
  });
  it('nothing clickable when sim disconnected', () => {
    const v = controlView(def(), st(), false);
    expect(v.positions.every((p) => !p.clickable)).toBe(true);
    expect(controlView(def(), st(), true).positions.every((p) => p.clickable)).toBe(true);
  });
  it('write-only shows unknown badge and no active', () => {
    const v = controlView(def({ capability: 'writeOnly' }), st({ value: 'UP' }), true);
    expect(v.badge).toBe('unknown');
    expect(active(v)).toEqual([]);
    expect(v.positions.every((p) => p.clickable)).toBe(true);
  });
  it('full control with null value is unknown', () => {
    expect(controlView(def(), st({ value: null }), true).badge).toBe('unknown');
    expect(controlView(def(), undefined, true).badge).toBe('unknown');
  });
  it('indicator is never clickable', () => {
    const v = controlView(def({ display: 'indicator', capability: 'readOnly' }), st(), true);
    expect(v.indicator).toBe(true);
    expect(v.positions.every((p) => !p.clickable)).toBe(true);
  });
  it('failed shows failed badge', () => {
    expect(controlView(def(), st({ status: 'failed' }), true).badge).toBe('failed');
  });
  it('non-settable position and unverified flag', () => {
    const d = def({ verified: false, positions: [{ value: 'UP', label: 'UP', settable: false }, { value: 'DOWN', label: 'DOWN', settable: true }] });
    const v = controlView(d, st(), true);
    expect(v.positions.map((p) => p.clickable)).toEqual([false, true]);
    expect(v.unverified).toBe(true);
  });
  it('disconnected shows no active position and unknown badge', () => {
    const v = controlView(def(), st({ value: 'UP' }), false);
    expect(active(v)).toEqual([]);
    expect(v.badge).toBe('unknown');
    expect(v.known).toBe(false);
  });
  it('readOnly capability renders as indicator, not clickable', () => {
    const v = controlView(def({ capability: 'readOnly' }), st(), true);
    expect(v.indicator).toBe(true);
    expect(v.positions.every((p) => !p.clickable)).toBe(true);
    expect(active(v)).toEqual(['UP']);
  });
  it('write-only is not known (no aria-pressed)', () => {
    expect(controlView(def({ capability: 'writeOnly' }), st(), true).known).toBe(false);
  });
});
