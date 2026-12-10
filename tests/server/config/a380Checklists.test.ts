import { describe, it, expect } from 'vitest';
import { loadChecklists } from '../../../src/server/config/checklists';
import { loadControlMaps } from '../../../src/server/config/controlMap';

describe('a380 checklists', () => {
  const lists = loadChecklists('config/checklists/a380.yaml');
  const map = loadControlMaps('config/aircraft').find(m => m.id === 'mock-a380')!;

  it('has the nine normal lists in order', () => {
    expect(lists.map(l => l.title)).toEqual(['Before Start', 'After Start', 'Before Takeoff', 'After Takeoff', 'Approach', 'Landing', 'After Landing', 'Parking', 'Securing']);
    for (const l of lists) expect(l.items.length).toBeGreaterThanOrEqual(4);
  });

  it('every autoCheck control id and value exists in mock-a380.yaml', () => {
    let n = 0;
    for (const l of lists) for (const it of l.items) {
      const ac = it.autoCheck;
      if (ac && 'control' in ac) {
        n++;
        const def = map.controls.find(c => c.id === ac.control);
        expect(def, `${l.id}: control ${ac.control}`).toBeTruthy();
        const vals = def!.positions.map(p => p.value);
        for (const v of ac.equals) expect(vals, `${ac.control}=${v}`).toContain(v);
      }
    }
    expect(n).toBeGreaterThan(5);
  });

  it('a lights item auto-checked from one light switch names that light, not all exterior lights', () => {
    for (const l of lists) for (const it of l.items) {
      if (it.autoCheck && 'control' in it.autoCheck && it.autoCheck.control === 'strobe') {
        expect(it.challenge, `${l.id}`).toMatch(/strobe/i);
      }
    }
    const securing = lists.find(l => l.id === 'securing')!;
    expect(securing.items.map(i => i.challenge)).not.toContain('Exterior lights');
  });
});
