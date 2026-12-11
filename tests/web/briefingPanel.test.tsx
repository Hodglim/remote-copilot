// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render } from 'preact';
import { BriefingPanel } from '../../src/web/components/BriefingPanel';
import type { FlightPlan, Route } from '../../src/shared/types';

describe('BriefingPanel', () => {
  it('has no Reload route button (it lives on the map)', () => {
    const el = document.createElement('div');
    render(<BriefingPanel briefing={null} route={null} online send={() => {}} />, el);
    expect(el.textContent).not.toContain('Reload route');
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
