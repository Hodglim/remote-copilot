// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render } from 'preact';
import { BriefingPanel } from '../../src/web/components/BriefingPanel';
import type { FlightPlan, Route } from '../../src/shared/types';

describe('BriefingPanel', () => {
  it('has a Reload route button that re-fetches the SimBrief plan', () => {
    const send = vi.fn();
    const el = document.createElement('div');
    render(<BriefingPanel briefing={null} route={null} online send={send} />, el);
    const btn = [...el.querySelectorAll('button')].find(b => b.textContent?.includes('Reload route'));
    expect(btn).toBeTruthy();
    btn!.click();
    expect(send).toHaveBeenCalledWith({ type: 'reloadRoute' });
  });
  it('disables Reload route while offline', () => {
    const el = document.createElement('div');
    render(<BriefingPanel briefing={null} route={null} online={false} send={() => {}} />, el);
    const btn = [...el.querySelectorAll('button')].find(b => b.textContent?.includes('Reload route'));
    expect(btn?.disabled).toBe(true);
  });

  it('links each airport of the flight to its ChartFox charts, in a new tab', () => {
    const route = {
      origin: { ident: 'EGLL', lat: 51.47, lon: -0.45 }, destination: { ident: 'OMDB', lat: 25.25, lon: 55.36 }, fixes: [], fetchedAt: '',
      plan: { alternate: 'OMAA', weights: {}, fuel: {}, weather: {} } as unknown as FlightPlan,
    } as Route;
    const el = document.createElement('div');
    render(<BriefingPanel briefing={null} route={route} online send={() => {}} />, el);
    const links = [...el.querySelectorAll<HTMLAnchorElement>('a.chart-link')];
    expect(links.map(a => [a.textContent, a.href])).toEqual([
      ['DEP EGLL', 'https://chartfox.org/EGLL'], ['ARR OMDB', 'https://chartfox.org/OMDB'], ['ALTN OMAA', 'https://chartfox.org/OMAA'],
    ]);
    for (const a of links) { expect(a.target).toBe('_blank'); expect(a.rel).toContain('noopener'); }
  });
});
