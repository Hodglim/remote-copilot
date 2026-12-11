import { useState } from 'preact/hooks';
import type { Briefing, BriefingField, FlightPlan, Route } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';
import { formatMass } from '../logic/fuelPlan';

const FIELDS: { field: BriefingField; label: string; unit: string }[] = [
  { field: 'v1', label: 'V1', unit: 'kt' }, { field: 'vr', label: 'VR', unit: 'kt' }, { field: 'v2', label: 'V2', unit: 'kt' },
  { field: 'f', label: 'F', unit: 'kt' }, { field: 's', label: 'S', unit: 'kt' }, { field: 'gd', label: 'Green dot', unit: 'kt' },
  { field: 'vapp', label: 'VAPP', unit: 'kt' }, { field: 'minimumsFt', label: 'Minimums (baro)', unit: 'ft' },
  { field: 'transAltFt', label: 'Trans alt', unit: 'ft' }, { field: 'transLevelFt', label: 'Trans level', unit: 'ft' },
];

interface Props { briefing: Briefing | null; route: Route | null; online: boolean; send: (m: ClientMsg) => void }

/** Free flight-sim charts (official AIP charts) - each pilot signs in with their own free ChartFox account. */
export const chartsUrl = (icao: string) => `https://chartfox.org/${encodeURIComponent(icao)}`;

function BriefingInput({ field, label, unit, value, online, send }: { field: BriefingField; label: string; unit: string; value: number | null; online: boolean; send: Props['send'] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = draft.trim() === '' ? null : Number(draft);
    if (v === null || Number.isFinite(v)) send({ type: 'setBriefing', field, value: v });
    setDraft(null);
  };
  return (
    <label class="brf-field">
      <span class="brf-label">{label}</span>
      <input
        type="text" inputMode="numeric" disabled={!online} aria-label={label}
        value={draft ?? (value === null ? '' : String(value))}
        onInput={e => setDraft((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }}
      />
      <span class="brf-unit">{unit}</span>
    </label>
  );
}

/** Shared briefing card: speeds and minimums both pilots see (and the callouts use), plus the OFP summary. */
export function BriefingPanel({ briefing, route, online, send }: Props) {
  const plan: FlightPlan | undefined = route?.plan;
  const m = (kg: number | null | undefined) => (kg == null || !plan ? '—' : formatMass(kg, plan.units));
  return (
    <div class="briefing">
      <h3 class="ctl-group-title">Speeds &amp; minimums</h3>
      <p class="brf-hint">Shared with both pilots. The callouts use V1/VR, F/S, VAPP, minimums and transition values.</p>
      <div class="brf-grid">
        {FIELDS.map(f => <BriefingInput key={f.field} {...f} value={briefing?.[f.field] ?? null} online={online} send={send} />)}
      </div>
      {plan?.vspeeds && <p class="brf-hint">V-speeds prefilled from SimBrief takeoff data{plan.vspeeds.flaps ? ` (flaps ${plan.vspeeds.flaps})` : ''}.</p>}
      <div class="brf-actions">
        <button type="button" class="map-btn" disabled={!online} onClick={() => send({ type: 'reloadRoute' })}>Reload route</button>
        <span class="brf-hint">Fetches your latest SimBrief plan. Fields you've typed in are kept.</span>
      </div>

      {route && (
        <>
          <h3 class="ctl-group-title">Charts</h3>
          <div class="chart-links">
            {([['DEP', route.origin.ident], ['ARR', route.destination.ident], ['ALTN', plan?.alternate ?? null]] as [string, string | null][])
              .flatMap(([role, icao]) => (icao ? [[role, icao] as const] : []))
              .map(([role, icao]) => (
                <a key={role} class="chart-link map-btn" href={chartsUrl(icao)} target="_blank" rel="noopener noreferrer">{role} {icao}</a>
              ))}
          </div>
          <p class="brf-hint">Opens ChartFox (free; sign in with your own account). Airport, SID, STAR and approach charts.</p>

          <h3 class="ctl-group-title">Flight plan</h3>
          <dl class="brf-ofp">
            <dt>Flight</dt><dd>{plan?.callsign ?? '—'}</dd>
            <dt>Departure</dt><dd>{route.origin.ident} {plan?.originRunway ? `RWY ${plan.originRunway}` : ''}</dd>
            <dt>Arrival</dt><dd>{route.destination.ident} {plan?.destRunway ? `RWY ${plan.destRunway}` : ''}</dd>
            <dt>Cruise</dt><dd>{plan?.cruiseAltFt ? `FL${Math.round(plan.cruiseAltFt / 100)}` : '—'}</dd>
            <dt>ZFW / TOW / LDW</dt><dd>{m(plan?.weights.zfw)} / {m(plan?.weights.tow)} / {m(plan?.weights.ldw)}</dd>
            <dt>Block / T-O / Land</dt><dd>{m(plan?.fuel.block)} / {m(plan?.fuel.takeoff)} / {m(plan?.fuel.landing)}</dd>
            <dt>Reserve + Altn</dt><dd>{m(plan?.fuel.reserve)} + {m(plan?.fuel.alternate)}</dd>
          </dl>
          {plan && (plan.weather.originMetar || plan.weather.destMetar) && (
            <>
              <h3 class="ctl-group-title">Weather (at planning time)</h3>
              {plan.weather.originMetar && <pre class="brf-wx">{plan.weather.originMetar}</pre>}
              {plan.weather.destMetar && <pre class="brf-wx">{plan.weather.destMetar}</pre>}
              {plan.weather.destTaf && <pre class="brf-wx dim">{plan.weather.destTaf}</pre>}
            </>
          )}
        </>
      )}
    </div>
  );
}
