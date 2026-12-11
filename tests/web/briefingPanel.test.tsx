// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render } from 'preact';
import { BriefingPanel } from '../../src/web/components/BriefingPanel';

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
});
