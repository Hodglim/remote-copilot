import { describe, it, expect } from 'vitest';
import { duration, rateTouchdown } from '../../src/web/logic/debrief';

describe('debrief formatting', () => {
  it('rates touchdowns', () => {
    expect(rateTouchdown(-90).label).toBe('Smooth');
    expect(rateTouchdown(-200).label).toBe('Normal');
    expect(rateTouchdown(-300).label).toBe('Firm');
    expect(rateTouchdown(-500)).toEqual({ label: 'Hard', tone: 'warn' });
    expect(rateTouchdown(-700).tone).toBe('bad');
  });
  it('formats durations', () => {
    expect(duration(0, 12 * 60_000)).toBe('12 min');
    expect(duration(0, 67 * 60_000)).toBe('1 h 07 min');
    expect(duration(null, 5)).toBeNull();
    expect(duration(10, 5)).toBeNull();
  });
});
