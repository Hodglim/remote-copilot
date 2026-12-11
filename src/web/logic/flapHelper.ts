import type { AircraftLimits, ControlDef } from '../../shared/types';

export interface FlapStatus {
  /** Current flap position value, null if unknown. */
  flaps: string | null;
  /** Limit for the current setting; null when clean or not configured. */
  vfe: number | null;
  /** Knots below the limit (negative = over). */
  marginKt: number | null;
  /** Next extension step and its limit. */
  next: { value: string; label: string; vfe: number } | null;
  state: 'ok' | 'near' | 'over' | 'none';
}

export const NEAR_KT = 10;

/** Flap speed limits for the PM: current VFE, margin, and the limit for the next step. */
export function flapStatus(ias: number | null, flapsDef: ControlDef | undefined, flaps: string | null, limits: AircraftLimits | undefined): FlapStatus {
  const none: FlapStatus = { flaps, vfe: null, marginKt: null, next: null, state: 'none' };
  if (!flapsDef || !limits || flaps === null) return none;
  const order = flapsDef.positions;
  const i = order.findIndex(p => p.value === flaps);
  const vfe = limits.vfe[flaps] ?? null;
  let next: FlapStatus['next'] = null;
  for (const p of order.slice(i + 1)) {
    const v = limits.vfe[p.value];
    if (v !== undefined) { next = { value: p.value, label: p.label, vfe: v }; break; }
  }
  if (vfe === null || ias === null) return { ...none, next };
  const marginKt = Math.round(vfe - ias);
  return { flaps, vfe, marginKt, next, state: marginKt < 0 ? 'over' : marginKt <= NEAR_KT ? 'near' : 'ok' };
}
