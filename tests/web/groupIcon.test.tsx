// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render } from 'preact';
import { groupIconKind, GroupIcon } from '../../src/web/components/GroupIcon';

describe('control group icons', () => {
  it('picks an icon from the group name, case-insensitively', () => {
    expect(groupIconKind('Gear & Flaps')).toBe('gear');
    expect(groupIconKind('Lights')).toBe('lights');
    expect(groupIconKind('Exterior lighting')).toBe('lights');
    expect(groupIconKind('Cabin')).toBe('cabin');
    expect(groupIconKind('Transponder')).toBe('radio');
    expect(groupIconKind('APU')).toBe('apu');
    expect(groupIconKind('Anti-ice')).toBe('ice');
    expect(groupIconKind('Something new')).toBeNull();
  });
  it('renders a decorative SVG, or nothing for an unknown group', () => {
    const el = document.createElement('div');
    render(<GroupIcon name="Lights" />, el);
    const svg = el.querySelector('svg.group-icon')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    render(<GroupIcon name="Something new" />, el);
    expect(el.querySelector('svg')).toBeNull();
  });
});
