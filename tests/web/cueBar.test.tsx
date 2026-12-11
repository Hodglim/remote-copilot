// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { Cue } from '../../src/shared/types';

vi.mock('../../src/web/logic/cabinAudio', () => ({ playAnnouncement: vi.fn() }));
import { playAnnouncement } from '../../src/web/logic/cabinAudio';
import { CueBar } from '../../src/web/components/CueBar';

const pa = (seq: number): Cue => ({ seq, at: 0, kind: 'pa', text: 'Arm doors', pa: 'doors-arm:double', speech: 'Cabin crew, arm doors.' });

let el: HTMLElement;
beforeEach(() => { el = document.createElement('div'); vi.mocked(playAnnouncement).mockClear(); });
afterEach(() => render(null, el));

const show = (cues: Cue[] | null) => act(() => render(<CueBar cues={cues} cabinAudio />, el));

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
