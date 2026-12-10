import { useEffect, useRef, useState } from 'preact/hooks';
import type { Cue } from '../../shared/types';
import { playAnnouncement } from '../logic/cabinAudio';

/** How long a new cue stays big and bright. */
export const FRESH_MS = 8000;

interface Props { cues: Cue[]; cabinAudio: boolean }

/**
 * The PM's prompt line: the newest callout/reminder/PF call, bright while fresh, then dimmed.
 * Cues that were already there when the page loaded are never treated as new (no flash, no audio).
 */
export function CueBar({ cues, cabinAudio }: Props) {
  const seen = useRef<number | null>(null);
  const [freshSeq, setFreshSeq] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const newest = cues[0] ?? null;

  useEffect(() => {
    const top = newest?.seq ?? 0;
    if (seen.current === null) { seen.current = top; return; } // first render: history, not news
    if (top <= seen.current) return;
    const fresh = cues.filter(c => c.seq > seen.current!);
    seen.current = top;
    setFreshSeq(top);
    if (cabinAudio) for (const c of [...fresh].reverse()) if (c.kind === 'pa' && c.pa) playAnnouncement(c.pa, c.speech);
    const timer = setTimeout(() => setFreshSeq(s => (s === top ? null : s)), FRESH_MS);
    return () => clearTimeout(timer);
  }, [newest?.seq]);

  const fresh = newest !== null && newest.seq === freshSeq;
  return (
    <section class={`area cues cue-bar${newest ? ` kind-${newest.kind}` : ''}${fresh ? ' fresh' : ''}`} aria-live="polite">
      {newest ? (
        <div class="cue-main">
          <span class="cue-kind">{KIND_LABEL[newest.kind]}</span>
          <span class="cue-text">{newest.text}</span>
          {newest.detail && <span class="cue-detail">{newest.detail}</span>}
        </div>
      ) : (
        <div class="cue-main idle"><span class="cue-text">Callouts and reminders appear here</span></div>
      )}
      {cues.length > 1 && (
        <button type="button" class="cue-history-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {open ? 'Hide' : 'Earlier'}
        </button>
      )}
      {open && (
        <ol class="cue-history">
          {cues.slice(1).map(c => (
            <li key={c.seq} class={`kind-${c.kind}`}>
              <span class="cue-time">{new Date(c.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span>{c.text}{c.detail ? ` - ${c.detail}` : ''}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const KIND_LABEL: Record<Cue['kind'], string> = {
  call: 'CALL', action: 'DO', ok: 'GATE', warn: 'CHECK', pf: 'PF', pa: 'CABIN',
};
