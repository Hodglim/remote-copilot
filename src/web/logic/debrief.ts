export type TouchdownRating = { label: string; tone: 'good' | 'ok' | 'warn' | 'bad' };

/** Sink rate at touchdown (fpm, negative = down) to a plain-words rating. */
export function rateTouchdown(vsFpm: number): TouchdownRating {
  const s = Math.abs(vsFpm);
  if (s <= 120) return { label: 'Smooth', tone: 'good' };
  if (s <= 240) return { label: 'Normal', tone: 'good' };
  if (s <= 360) return { label: 'Firm', tone: 'ok' };
  if (s <= 600) return { label: 'Hard', tone: 'warn' };
  return { label: 'Very hard - inspection', tone: 'bad' };
}

/** "1 h 07 min" / "12 min"; null when either end is missing. */
export function duration(fromMs: number | null, toMs: number | null): string | null {
  if (fromMs === null || toMs === null || toMs < fromMs) return null;
  const min = Math.round((toMs - fromMs) / 60_000);
  const h = Math.floor(min / 60);
  return h > 0 ? `${h} h ${String(min % 60).padStart(2, '0')} min` : `${min} min`;
}

export function clock(ms: number | null): string {
  return ms === null ? '—' : new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
