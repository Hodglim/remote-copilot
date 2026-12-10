import type { ControlDef, ControlState } from '../../shared/types';

export interface ControlView {
  id: string;
  label: string;
  positions: {
    value: string; label: string; active: boolean; clickable: boolean; pendingTarget: boolean;
    /** Why this position can't be selected right now (an unmet interlock), e.g. "Needs Speedbrake at RET". */
    blocked?: string;
  }[];
  badge: 'pending' | 'failed' | 'unknown' | null;
  unverified: boolean;
  indicator: boolean;
  /** true only when a value was actually read from the sim and the link is live. */
  known: boolean;
  /** For a readout: the control id it is shown under. */
  attachTo?: string;
}

/** Read access to the other controls, for interlocks. `value` must already be null when not live. */
export interface ControlLookup {
  value(id: string): string | null;
  label(id: string): string;
}

const NO_LOOKUP: ControlLookup = { value: () => null, label: (id) => id };

/** `active` only ever reflects the value read from the sim, never a requested target. */
export function controlView(def: ControlDef, st: ControlState | undefined, simConnected: boolean, others: ControlLookup = NO_LOOKUP): ControlView {
  const indicator = def.display === 'indicator' || def.capability === 'readOnly';
  const writeOnly = def.capability === 'writeOnly';
  const value = writeOnly || !simConnected ? null : (st?.value ?? null);
  const pendingTarget = st?.status === 'pending' ? st.target : undefined;

  let badge: ControlView['badge'] = null;
  if (st?.status === 'failed') badge = 'failed';
  else if (st?.status === 'pending') badge = 'pending';
  else if (writeOnly || value === null) badge = 'unknown';

  const view: ControlView = {
    id: def.id,
    label: def.label,
    positions: def.positions.map((p) => {
      // Interlock: unmet (or unknown) requirement blocks the position, mirroring the server's refusal.
      const req = p.requires;
      const reqNow = req ? others.value(req.control) : null;
      const blocked = req && (reqNow === null || !req.equals.includes(reqNow))
        ? `Needs ${others.label(req.control)} at ${req.equals.join(' or ')}`
        : undefined;
      return {
        value: p.value,
        label: p.label,
        active: value !== null && p.value === value,
        clickable: simConnected && def.capability !== 'readOnly' && p.settable && !indicator && !blocked,
        pendingTarget: pendingTarget !== undefined && p.value === pendingTarget,
        ...(blocked ? { blocked } : {}),
      };
    }),
    badge,
    unverified: !def.verified,
    indicator,
    known: value !== null,
  };
  if (def.attachTo !== undefined) view.attachTo = def.attachTo;
  return view;
}
