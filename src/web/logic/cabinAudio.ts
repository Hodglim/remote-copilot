/**
 * Cabin audio for the cockpit speaker: an Airbus-style chime (Web Audio) followed by the announcement
 * read out by the browser's speech engine. Plays only on devices where it's switched on.
 */
const KEY = 'remote-copilot.cabinAudio';
const CHIME_KEY = 'remote-copilot.calloutChime';

const isSimPc = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
function stored(key: string): boolean | null {
  try { const v = localStorage.getItem(key); return v === null ? null : v === '1'; } catch { return null; }
}
function store(key: string, on: boolean): void {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* ignore */ }
}

/** Cabin PAs: on by default only on the PC running the sim (they're heard in the cockpit). */
export function cabinAudioDefault(): boolean { return stored(KEY) ?? isSimPc(); }
export function setCabinAudio(on: boolean): void { store(KEY, on); }

/** Callout chime: on by default everywhere except the sim PC (it's for the co-pilot's attention). */
export function calloutChimeDefault(): boolean { return stored(CHIME_KEY) ?? !isSimPc(); }
export function setCalloutChime(on: boolean): void { store(CHIME_KEY, on); }

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

/** One "ding" = high then low tone; 'double'/'triple' repeat it. Returns seconds taken. */
export function playChime(kind: string): number {
  const c = audio();
  if (!c) return 0;
  const n = kind === 'triple' ? 3 : kind === 'double' ? 2 : 1;
  const t0 = c.currentTime + 0.05;
  for (let i = 0; i < n; i++) {
    for (const [freq, offset] of [[1046.5, 0], [830.6, 0.45]] as const) {
      const osc = c.createOscillator(), g = c.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = t0 + i * 1.1 + offset;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.25, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.9);
      osc.connect(g).connect(c.destination);
      osc.start(start);
      osc.stop(start + 1);
    }
  }
  return n * 1.1 + 0.4;
}

export function speak(text: string, delayS = 0): void {
  if (!('speechSynthesis' in window)) return;
  setTimeout(() => {
    const u = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const v = voices.find(x => x.lang === 'en-GB') ?? voices.find(x => x.lang.startsWith('en'));
    if (v) u.voice = v;
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
  }, delayS * 1000);
}

/** cue.pa is "<id>:<chime>". */
export function playAnnouncement(pa: string, speech: string | undefined): void {
  const chime = pa.split(':')[1] ?? 'single';
  const took = playChime(chime);
  if (speech) speak(speech, took);
}

/**
 * A soft attention tone when a callout appears: one short sine "pip" (gentle, under the cabin chime's level);
 * warnings get two slightly lower, quicker pips.
 */
export function playCalloutChime(kind: 'normal' | 'warn'): void {
  const c = audio();
  if (!c) return;
  const tones: [freq: number, offset: number][] = kind === 'warn' ? [[740, 0], [740, 0.18]] : [[988, 0]];
  const t0 = c.currentTime + 0.02;
  for (const [freq, offset] of tones) {
    const osc = c.createOscillator(), g = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const start = t0 + offset;
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(0.12, start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    osc.connect(g).connect(c.destination);
    osc.start(start);
    osc.stop(start + 0.4);
  }
}
