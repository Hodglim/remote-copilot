/**
 * Small line icons beside the control group headings, so a section is easy to spot at a glance.
 * Chosen from keywords in the group name, so groups added to an aircraft's YAML later still get one.
 */
export type GroupIconKind = 'gear' | 'lights' | 'cabin' | 'radio' | 'apu' | 'ice';

const RULES: [RegExp, GroupIconKind][] = [
  [/gear|flap/i, 'gear'],
  [/light/i, 'lights'],
  [/cabin|seat|sign/i, 'cabin'],
  [/transponder|radio|xpdr|comm/i, 'radio'],
  [/\bapu\b/i, 'apu'],
  [/ice|de-?ic/i, 'ice'],
];

export function groupIconKind(name: string): GroupIconKind | null {
  return RULES.find(([re]) => re.test(name))?.[1] ?? null;
}

/** 24x24 stroke paths; drawn in currentColor. */
const PATHS: Record<GroupIconKind, string[]> = {
  // landing-gear wheel on its strut
  gear: ['M12 2v5', 'M9 7h6', 'M12 7a7 7 0 1 0 0.01 0', 'M12 11.5a2.5 2.5 0 1 0 0.01 0'],
  // light bulb
  lights: ['M9 18h6', 'M10 21h4', 'M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z'],
  // passenger seat
  cabin: ['M7 3v10a3 3 0 0 0 3 3h6', 'M7 10h5a3 3 0 0 1 3 3v3', 'M10 16l-1.5 5', 'M16 16l1.5 5'],
  // radio waves
  radio: ['M12 10.5a1.5 1.5 0 1 0 0.01 0', 'M8.5 8.5a5 5 0 0 0 0 7', 'M15.5 8.5a5 5 0 0 1 0 7', 'M5.6 5.6a9 9 0 0 0 0 12.8', 'M18.4 5.6a9 9 0 0 1 0 12.8'],
  // turbine fan
  apu: ['M12 3a9 9 0 1 0 0.01 0', 'M12 12c0-3.5 1-5.5 3.5-7', 'M12 12c3.5 0 5.5 1 7 3.5', 'M12 12c0 3.5-1 5.5-3.5 7', 'M12 12c-3.5 0-5.5-1-7-3.5'],
  // snowflake
  ice: ['M12 2v20', 'M3.3 7l17.4 10', 'M3.3 17l17.4-10', 'M9 3.5l3 2 3-2', 'M9 20.5l3-2 3 2'],
};

export function GroupIcon({ name }: { name: string }) {
  const kind = groupIconKind(name);
  if (!kind) return null;
  return (
    <svg class="group-icon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      {PATHS[kind].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
