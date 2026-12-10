import type { ControlDef, ControlState } from '../../shared/types';

export interface ControlView {
  id: string;
  label: string;
  positions: { value: string; label: string; active: boolean; clickable: boolean; pendingTarget: boolean }[];
  badge: 'pending' | 'failed' | 'unknown' | null;
  unverified: boolean;
  indicator: boolean;
  /** true only when a value was actually read from the sim and the link is live. */
  known: boolean;
}

/** `active` only ever reflects the value read from the sim, never a requested target. */
export function controlView(def: ControlDef, st: ControlState | undefined, simConnected: boolean): ControlView {
  const indicator = def.display === 'indicator' || def.capability === 'readOnly';
  const writeOnly = def.capability === 'writeOnly';
  const value = writeOnly || !simConnected ? null : (st?.value ?? null);
  const pendingTarget = st?.status === 'pending' ? st.target : undefined;

  let badge: ControlView['badge'] = null;
  if (st?.status === 'failed') badge = 'failed';
  else if (st?.status === 'pending') badge = 'pending';
  else if (writeOnly || value === null) badge = 'unknown';

  return {
    id: def.id,
    label: def.label,
    positions: def.positions.map((p) => ({
      value: p.value,
      label: p.label,
      active: value !== null && p.value === value,
      clickable: simConnected && def.capability !== 'readOnly' && p.settable && !indicator,
      pendingTarget: pendingTarget !== undefined && p.value === pendingTarget,
    })),
    badge,
    unverified: !def.verified,
    indicator,
    known: value !== null,
  };
}
