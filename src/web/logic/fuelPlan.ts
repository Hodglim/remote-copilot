import type { FlightPlan, Telemetry } from '../../shared/types';
import { alongTrack } from '../../shared/geo';

export interface FuelStatus {
  actualKg: number;
  planKg: number;
  deltaKg: number;
  /** Projected fuel at destination: planned landing fuel + today's difference. */
  efobKg: number | null;
  /** Reserve + alternate: landing with less than this is a problem. */
  minLandingKg: number | null;
  alongNm: number;
  totalNm: number;
  state: 'ok' | 'low' | 'critical';
}

/** More than this share of the take-off fuel below plan = 'low'. */
export const LOW_SHARE = 0.015;
/** Further off the planned route than this, a comparison means little. */
const MAX_OFF_NM = 60;

export function fuelStatus(plan: FlightPlan | undefined, t: Telemetry | null): FuelStatus | null {
  if (!plan || !t || t.fuelKg === undefined) return null;
  const prof = plan.fuelProfile;
  if (prof.length < 2) return null;
  const pos = alongTrack(t, prof, prof.map(p => p.distNm));
  if (!pos || pos.offNm > MAX_OFF_NM) return null;
  let i = 0;
  while (i < prof.length - 2 && prof[i + 1]!.distNm < pos.alongNm) i++;
  const a = prof[i]!, b = prof[i + 1]!;
  const f = b.distNm > a.distNm ? (pos.alongNm - a.distNm) / (b.distNm - a.distNm) : 0;
  const planKg = a.fuelKg + (b.fuelKg - a.fuelKg) * Math.max(0, Math.min(1, f));
  const deltaKg = t.fuelKg - planKg;
  const efobKg = plan.fuel.landing === null ? null : plan.fuel.landing + deltaKg;
  const minLandingKg = plan.fuel.reserve === null ? null : plan.fuel.reserve + (plan.fuel.alternate ?? 0);
  const base = plan.fuel.takeoff ?? prof[0]!.fuelKg;
  const state = efobKg !== null && minLandingKg !== null && efobKg < minLandingKg ? 'critical'
    : deltaKg < -base * LOW_SHARE ? 'low' : 'ok';
  return { actualKg: t.fuelKg, planKg, deltaKg, efobKg, minLandingKg, alongNm: pos.alongNm, totalNm: prof.at(-1)!.distNm, state };
}

const LB_PER_KG = 2.20462262;
/** "102.4 t" / "225.8k lb" (or "-1.7 t" with sign) in the plan's units. */
export function formatMass(kg: number, units: 'kg' | 'lb', signed = false): string {
  const v = units === 'lb' ? (kg * LB_PER_KG) / 1000 : kg / 1000;
  const s = `${signed && v > 0 ? '+' : ''}${v.toFixed(1)}`;
  return units === 'lb' ? `${s}k lb` : `${s} t`;
}
