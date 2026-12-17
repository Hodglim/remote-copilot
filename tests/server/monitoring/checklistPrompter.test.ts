import { describe, it, expect } from 'vitest';
import { ChecklistPrompter } from '../../../src/server/monitoring/checklistPrompter';
import { emptyBriefing } from '../../../src/server/server';
import type { Telemetry } from '../../../src/shared/types';

const base: Telemetry = { altFt: 100, hdgDeg: 0, iasKt: 0, vsFpm: 0, gsKt: 0, lat: 0, lon: 0, trackDeg: 0, aglFt: 0, onGround: true };
const LISTS = ['after-start', 'before-takeoff', 'after-takeoff', 'approach', 'landing', 'after-landing', 'parking'];

function flight(steps: { t?: Partial<Telemetry>; c?: Record<string, string>; dt?: number; tick?: string }[], transLevelFt: number | null = 7000,
  initial: Record<string, string> = { gear: 'DOWN', flaps: '2', beacon: 'ON' }) {
  const p = new ChecklistPrompter();
  const ctl: Record<string, string> = { ...initial };
  const complete = new Set<string>();
  const out: string[] = [];
  let now = 0;
  for (const s of steps) {
    Object.assign(ctl, s.c);
    if (s.tick) complete.add(s.tick);
    now += s.dt ?? 250;
    for (const r of p.update({
      t: { ...base, ...s.t }, nowMs: now, control: id => ctl[id] ?? null,
      briefing: { ...emptyBriefing(), transLevelFt },
      isComplete: id => (LISTS.includes(id) ? complete.has(id) : null),
    })) out.push(r.listId);
  }
  return out;
}

const air = (altFt: number, vsFpm: number, aglFt = altFt) => ({ t: { onGround: false, altFt, vsFpm, aglFt, iasKt: 250, gsKt: 250 } });

describe('ChecklistPrompter', () => {
  it('prompts each list once at its moment through a whole flight', () => {
    expect(flight([
      {}, { t: { gsKt: 10 } }, { t: { gsKt: 10 } },
      air(1000, 2000), { ...air(3000, 2000), c: { gear: 'UP', flaps: '0' } }, air(30000, 0),
      air(8000, -1500), air(6500, -1500),
      { ...air(2500, -700), c: { gear: 'DOWN', flaps: 'FULL' } },
      { t: { gsKt: 120, iasKt: 120 } }, { t: { gsKt: 20 } }, { t: { gsKt: 15 }, dt: 16_000 },
      { t: { gsKt: 0 } }, { t: { gsKt: 0 }, c: { beacon: 'OFF' } },
    ])).toEqual(['after-start', 'before-takeoff', 'after-takeoff', 'approach', 'landing', 'after-landing', 'parking']);
  });
  it('skips lists already complete, and After Start once it is done', () => {
    expect(flight([{ tick: 'after-start' }, { t: { gsKt: 10 }, tick: 'before-takeoff' }, { t: { gsKt: 10 } }])).toEqual([]);
  });
  it('uses 10,000 ft for the Approach checklist without a transition level', () => {
    expect(flight([air(12000, -1500), air(10500, -1500), air(9900, -1500)], null)).toEqual(['approach']);
  });
  it('without gear/flaps readbacks, After Takeoff comes once above 3000 ft climbing', () => {
    expect(flight([{}, air(1000, 2000), air(2900, 2000)], 7000, {})).toEqual([]);
    expect(flight([{}, air(1000, 2000), air(3100, 2000)], 7000, {})).toEqual(['after-takeoff']);
  });
  it('starts over when taxiing out after parking', () => {
    const steps = [
      {}, { t: { gsKt: 10 } }, air(500, 1000), { t: { gsKt: 0 } }, { t: { gsKt: 0 }, c: { beacon: 'OFF' } },
      { t: { gsKt: 10 }, c: { beacon: 'ON' } }, { t: { gsKt: 10 } },
    ];
    expect(flight(steps).filter(x => x === 'before-takeoff')).toHaveLength(2);
  });
});
