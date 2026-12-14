import { useEffect, useRef, useState } from 'preact/hooks';
import type { Cue } from '../../shared/types';
import { playAnnouncement, playCalloutChime } from '../logic/cabinAudio';

/** How long a new cue stays big and bright. */
export const FRESH_MS = 8000;

/** `cues` is null until the server's state has arrived (or while the connection is down). */
interface Props {
  cues: Cue[] | null; cabinAudio: boolean;
  /** Soft tone when new callouts appear (cabin PAs have their own chime). */
  calloutChime?: boolean;
}

/**
 * The PM's prompt line: the newest callout/reminder/announcement, bright while fresh, then dimmed.
 * Cues that were already there when the page loaded are never treated as new (no flash, no audio).
 */
export function CueBar({ cues: maybeCues, cabinAudio, calloutChime = false }: Props) {
  const seen = useRef<number | null>(null);
  const [freshSeq, setFreshSeq] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const loaded = maybeCues !== null;
  const cues = maybeCues ?? [];
  const newest = cues[0] ?? null;

  useEffect(() => {
    if (!loaded) return; // nothing from the server yet: don't mistake its history for news
    const top = newest?.seq ?? 0;
    // First state received is history, not news. A lower number means the server restarted: start over.
    if (seen.current === null || top < seen.current) { seen.current = top; return; }
    if (top === seen.current) return;
    const fresh = cues.filter(c => c.seq > seen.current!);
    seen.current = top;
    setFreshSeq(top);
    if (cabinAudio) for (const c of [...fresh].reverse()) if (c.kind === 'pa' && c.pa) playAnnouncement(c.pa, c.speech);
    const callouts = fresh.filter(c => c.kind !== 'pa');
    if (calloutChime && callouts.length) playCalloutChime(callouts.some(c => c.kind === 'warn') ? 'warn' : 'normal');
    const timer = setTimeout(() => setFreshSeq(s => (s === top ? null : s)), FRESH_MS);
    return () => clearTimeout(timer);
  }, [loaded, newest?.seq]);

  const fresh = newest !== null && newest.seq === freshSeq;
  return (
    <section class={`area cues cue-bar${newest ? ` kind-${newest.kind}` : ''}${fresh ? ' fresh' : ''}`} aria-live="polite">
      {newest ? (
        <div class="cue-main">
          <span class="cue-kind">{kindLabel(newest)}</span>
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
  call: 'CALL', action: 'DO', ok: 'GATE', warn: 'CHECK', pa: 'CABIN',
};

/** Green cues are either approach gates or "done" news (checklist complete, flight complete). */
export function kindLabel(c: Cue): string {
  return c.kind === 'ok' && !/^\d+ - /.test(c.text) ? 'DONE' : KIND_LABEL[c.kind];
}
