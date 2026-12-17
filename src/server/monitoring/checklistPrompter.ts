import type { Briefing, Telemetry } from '../../shared/types';

export interface PromptInput {
  t: Telemetry;
  nowMs: number;
  control: (id: string) => string | null;
  briefing: Briefing;
  /** true = every item ticked, false = not yet, null = no such checklist. */
  isComplete: (listId: string) => boolean | null;
}
export interface Prompt { listId: string; detail: string }

const TAXI_KT = 5;
const STOPPED_KT = 1;
/** After the landing rollout, taxiing this long before prompting the After Landing checklist. */
const AFTER_LANDING_DELAY_MS = 15_000;
/** Without a beacon readback, stopped this long after landing counts as parked. */
const PARKED_FALLBACK_MS = 60_000;

/**
 * Says when each normal checklist is due, from the flight phase - the PM's "checklist please" moments.
 * Each prompt fires once per flight and never for a list that's already complete.
 * List ids are those in config/checklists/a380.yaml; a missing list is skipped.
 */
export class ChecklistPrompter {
  private fired = new Set<string>();
  private prev: Telemetry | null = null;
  private airborneSeen = false;
  private landed = false;
  private slowSince: number | null = null;
  private stoppedSince: number | null = null;

  reset(): void {
    this.fired.clear();
    this.prev = null;
    this.airborneSeen = false;
    this.landed = false;
    this.slowSince = null;
    this.stoppedSince = null;
  }

  update(i: PromptInput): Prompt[] {
    const { t } = i;
    const prev = this.prev;
    this.prev = t;
    if (t.onGround === undefined || !prev) return [];
    const out: Prompt[] = [];
    const due = (listId: string, detail: string) => {
      if (this.fired.has(listId)) return;
      const done = i.isComplete(listId);
      this.fired.add(listId); // even when complete or missing: this moment has passed
      if (done === false) out.push({ listId, detail });
    };
    const ctl = i.control;

    if (t.onGround && !this.airborneSeen) {
      // Taxi out
      if (t.gsKt >= TAXI_KT) {
        if (i.isComplete('after-start') === false) due('after-start', 'Taxiing - After Start checklist not finished');
        due('before-takeoff', 'Complete before entering the runway');
      }
    } else if (!t.onGround) {
      if (this.landed) { this.landed = false; this.slowSince = null; this.stoppedSince = null; } // touch-and-go / bounce
      this.airborneSeen = true;
      const gear = ctl('gear'), flaps = ctl('flaps');
      const cleanedUp = gear !== null && flaps !== null ? gear === 'UP' && flaps === '0' : (t.aglFt ?? 0) > 3000 && t.vsFpm > 0;
      if (cleanedUp) due('after-takeoff', 'Gear up, flaps 0');
      const approachLevel = i.briefing.transLevelFt ?? 10_000;
      if (prev.altFt > approachLevel && t.altFt <= approachLevel && t.vsFpm < 0) {
        due('approach', i.briefing.transLevelFt !== null ? 'Passing transition level' : 'Passing 10,000 ft');
      }
      if (gear === 'DOWN' && (flaps === '3' || flaps === 'FULL') && t.vsFpm < 0 && (t.aglFt ?? Infinity) < 5000) {
        due('landing', `Gear down, flaps ${flaps}`);
      }
    } else {
      // On the ground after flying
      this.landed = true;
      if (t.gsKt < 30) {
        this.slowSince ??= i.nowMs;
        if (i.nowMs - this.slowSince >= AFTER_LANDING_DELAY_MS) due('after-landing', 'Runway vacated');
      }
      if (t.gsKt < STOPPED_KT) {
        this.stoppedSince ??= i.nowMs;
        const beacon = ctl('beacon');
        if (beacon === 'OFF' || (beacon === null && i.nowMs - this.stoppedSince >= PARKED_FALLBACK_MS)) {
          due('parking', 'Engines off');
        }
      } else this.stoppedSince = null;
      // Taxiing out again after parking: a new flight
      if (this.fired.has('parking') && t.gsKt >= TAXI_KT) { this.reset(); this.prev = t; }
    }
    return out;
  }
}
