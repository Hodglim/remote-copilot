import type { Debrief } from '../../shared/types';
import { clock, duration, rateTouchdown } from '../logic/debrief';
import { formatMass } from '../logic/fuelPlan';

const STATUS: Record<Debrief['status'], string> = {
  taxi: 'Taxiing out', airborne: 'In flight', landed: 'Landed - taxiing in', complete: 'Flight complete',
};
const n0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

/** The post-flight debrief (and, during the flight, what's been recorded so far). */
export function DebriefPanel({ debrief: d }: { debrief: Debrief | null }) {
  if (!d) return <p class="brf-hint">Fly a flight and the debrief builds up here: it starts when you first taxi and completes when the engines are off at the gate.</p>;
  const td = d.touchdown;
  const rating = td ? rateTouchdown(td.vsFpm) : null;
  const fuelDelta = d.landingFuelKg !== null && d.plannedLandingFuelKg !== null ? d.landingFuelKg - d.plannedLandingFuelKg : null;
  const lists = d.checklists;
  const done = lists.filter(l => l.complete).length;
  return (
    <div class="debrief">
      <div class={`dbf-status st-${d.status}`}>
        <span>{STATUS[d.status]}</span>
        {(d.origin || d.destination) && <span class="dbf-route">{d.origin ?? '?'} → {d.destination ?? '?'}</span>}
      </div>

      <h3 class="ctl-group-title">Times</h3>
      <dl class="brf-ofp">
        <dt>Off blocks / Takeoff</dt><dd>{clock(d.blockOffAt)} / {clock(d.takeoffAt)}</dd>
        <dt>Landing / On blocks</dt><dd>{clock(d.landingAt)} / {clock(d.blockOnAt)}</dd>
        <dt>Air time</dt><dd>{duration(d.takeoffAt, d.landingAt) ?? '—'}</dd>
        <dt>Block time</dt><dd>{duration(d.blockOffAt, d.blockOnAt) ?? '—'}</dd>
        <dt>Max altitude / Distance</dt><dd>{n0.format(Math.round(d.maxAltFt / 100) * 100)} ft / {n0.format(d.airDistanceNm)} nm</dd>
      </dl>

      <h3 class="ctl-group-title">Landing</h3>
      {td && rating ? (
        <div class="dbf-landing">
          <span class={`dbf-badge tone-${rating.tone}`}>{rating.label}</span>
          <span class="dbf-big">{td.vsFpm} fpm</span>
          <span class="mon-sub">{td.g !== null ? `${td.g.toFixed(2)} G · ` : ''}{td.iasKt} kt{td.bounces ? ` · ${td.bounces} bounce${td.bounces > 1 ? 's' : ''}` : ''}</span>
        </div>
      ) : <p class="brf-hint">{d.rejectedTakeoff ? 'Rejected takeoff.' : 'Not landed yet.'}</p>}

      <h3 class="ctl-group-title">Approach</h3>
      {d.gates.length === 0 && d.goArounds === 0 ? <p class="brf-hint">No approach gates yet.</p> : (
        <ul class="dbf-list">
          {d.gates.map((g, i) => (
            <li key={i} class={g.stable ? 'ok' : 'bad'}>
              <span class="dbf-mark">{g.stable ? '✓' : '✗'}</span>{g.ft} ft {g.stable ? 'stable' : 'not stable'}
              {g.detail && <span class="mon-sub"> - {g.detail}</span>}
            </li>
          ))}
          {d.goArounds > 0 && <li class="warn"><span class="dbf-mark">↻</span>{d.goArounds} go-around{d.goArounds > 1 ? 's' : ''}</li>}
        </ul>
      )}

      <h3 class="ctl-group-title">Monitoring</h3>
      <ul class="dbf-list">
        <li class={d.flapOverspeeds ? 'bad' : 'ok'}>
          <span class="dbf-mark">{d.flapOverspeeds ? '✗' : '✓'}</span>
          {d.flapOverspeeds ? `Flap limit exceeded ${d.flapOverspeeds}× (worst +${d.maxFlapOverKt} kt)` : 'No flap overspeeds'}
        </li>
        <li><span class="dbf-mark">•</span>{d.callouts} callouts prompted</li>
        {fuelDelta !== null && (
          <li class={fuelDelta < 0 ? 'warn' : 'ok'}>
            <span class="dbf-mark">⛽</span>Landed with {formatMass(d.landingFuelKg!, d.units)} (plan {formatMass(d.plannedLandingFuelKg!, d.units)}, {formatMass(fuelDelta, d.units, true)})
          </li>
        )}
        {d.takeoffFuelKg !== null && d.landingFuelKg !== null && (
          <li><span class="dbf-mark">•</span>Burned {formatMass(d.takeoffFuelKg - d.landingFuelKg, d.units)} takeoff to touchdown</li>
        )}
      </ul>

      {lists.length > 0 && (
        <>
          <h3 class="ctl-group-title">Checklists {done}/{lists.length}</h3>
          <ul class="dbf-list">
            {lists.map(l => (
              <li key={l.id} class={l.complete ? 'ok' : 'bad'}><span class="dbf-mark">{l.complete ? '✓' : '✗'}</span>{l.title}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
