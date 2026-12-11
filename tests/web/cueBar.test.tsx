// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { Cue } from '../../src/shared/types';

vi.mock('../../src/web/logic/cabinAudio', () => ({ playAnnouncement: vi.fn(), playCalloutChime: vi.fn() }));
import { playAnnouncement, playCalloutChime } from '../../src/web/logic/cabinAudio';
import { CueBar } from '../../src/web/components/CueBar';

const pa = (seq: number): Cue => ({ seq, at: 0, kind: 'pa', text: 'Arm doors', pa: 'doors-arm:double', speech: 'Cabin crew, arm doors.' });
const call = (seq: number, kind: Cue['kind'] = 'call'): Cue => ({ seq, at: 0, kind, text: 'V1' });

let el: HTMLElement;
beforeEach(() => { el = document.createElement('div'); vi.mocked(playAnnouncement).mockClear(); vi.mocked(playCalloutChime).mockClear(); });
afterEach(() => render(null, el));

const show = (cues: Cue[] | null, calloutChime = false) => act(() => render(<CueBar cues={cues} cabinAudio calloutChime={calloutChime} />, el));

describe('CueBar cabin audio', () => {
  it('does not replay announcements already in the history when the page loads', () => {
    show(null);                 // page open, nothing from the server yet
    show([pa(2), pa(1)]);       // first state: history
    expect(playAnnouncement).not.toHaveBeenCalled();
  });

  it('plays an announcement that arrives after the page has loaded', () => {
    show(null);
    show([pa(1)]);
    show([pa(2), pa(1)]);
    expect(playAnnouncement).toHaveBeenCalledTimes(1);
  });

  it('does not replay history after a reconnect', () => {
    show([pa(1)]);
    show(null);                 // connection lost
    show([pa(1)]);
    expect(playAnnouncement).not.toHaveBeenCalled();
  });

  it('starts over when the server restarts and its numbering resets', () => {
    show([pa(5)]);
    show(null);
    show([pa(1)]);              // restarted server's history: not news
    show([pa(2), pa(1)]);       // genuinely new
    expect(playAnnouncement).toHaveBeenCalledTimes(1);
  });
});

describe('CueBar callout chime', () => {
  it('chimes once for new callouts, not for history', () => {
    show(null, true);
    show([call(1)], true);                       // history
    expect(playCalloutChime).not.toHaveBeenCalled();
    show([call(3), call(2), call(1)], true);     // two new at once: one chime
    expect(playCalloutChime).toHaveBeenCalledTimes(1);
    expect(playCalloutChime).toHaveBeenCalledWith('normal');
  });
  it('uses the warning chime when any new cue is a warning', () => {
    show([call(1)], true);
    show([call(3, 'warn'), call(2), call(1)], true);
    expect(playCalloutChime).toHaveBeenCalledWith('warn');
  });
  it('stays silent for cabin announcements (they have their own chime) and when switched off', () => {
    show([call(1)], true);
    show([pa(2), call(1)], true);
    show([call(3), pa(2), call(1)], false);
    expect(playCalloutChime).not.toHaveBeenCalled();
  });
});
