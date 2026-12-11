import type { AppState, ReadoutDef, ReadoutDisplay } from '../../shared/types';
import { flapStatus } from '../logic/flapHelper';
import { formatMass, fuelStatus } from '../logic/fuelPlan';

interface Props { state: AppState | null; live: boolean }

const n0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

/** The FCU's managed dot. */
const DOT = '•';

export function formatReadout(d: ReadoutDef, v: number | null, show?: ReadoutDisplay): string {
  const dot = show?.dot ? DOT : '';
  if (show?.dashes) return (d.format === 'vs' ? '-----' : '---') + dot;
  if (v === null) return '—';
  return formatValue(d, v) + dot;
}

function formatValue(d: ReadoutDef, v: number): string {
  switch (d.format) {
    case 'heading': return String(((Math.round(v) % 360) + 360) % 360).padStart(3, '0');
    case 'altitude': return n0.format(Math.round(v / 10) * 10);
    case 'vs': { const r = Math.round(v / 50) * 50; return `${r > 0 ? '+' : ''}${n0.format(r)}`; }
    case 'flag': return v !== 0 ? 'ON' : 'OFF';
    default: return n0.format(Math.round(v));
  }
}

/** The PM's instrument scan: flap limits, fuel against plan, FCU mirror and master lights. */
export function MonitorStrip({ state, live }: Props) {
  const t = live ? (state?.telemetry ?? null) : null;
  const flapsDef = state?.controls.defs.find(d => d.id === 'flaps');
  const flapsVal = live ? (state?.controls.states.flaps?.value ?? null) : null;
  const flap = flapStatus(t?.iasKt ?? null, flapsDef, flapsVal, state?.controls.limits);
  const plan = state?.route.route?.plan;
  const fuel = fuelStatus(plan, t);
  const units = plan?.units ?? 'kg';
  const ro = state?.readouts;
  const values = live ? (ro?.values ?? {}) : {};
  const fcu = (ro?.defs ?? []).filter(d => d.format !== 'flag' && !d.alert);
  const flags = (ro?.defs ?? []).filter(d => d.format === 'flag' && !d.alert);
  const alerts = (ro?.defs ?? []).filter(d => d.alert);

  return (
    <section class="area monitor monitor-strip">
      <div class={`mon-tile flap-${flap.state}`}>
        <div class="mon-label">FLAPS {flap.flaps ?? ''}</div>
        {flap.vfe !== null ? (
          <div class="mon-value">VFE {flap.vfe}<span class="mon-sub">{flap.marginKt! < 0 ? `${-flap.marginKt!} kt OVER` : `${flap.marginKt} kt margin`}</span></div>
        ) : flap.next ? (
          <div class="mon-value">Flaps {flap.next.label} below {flap.next.vfe} kt<span class="mon-sub">next setting</span></div>
        ) : <div class="mon-value dim">—</div>}
      </div>

      <div class={`mon-tile fuel-${fuel?.state ?? 'none'}`}>
        <div class="mon-label">FUEL vs PLAN</div>
        {fuel ? (
          <div class="mon-value">
            {formatMass(fuel.actualKg, units)}
            <span class="mon-sub">plan {formatMass(fuel.planKg, units)} ({formatMass(fuel.deltaKg, units, true)})</span>
          </div>
        ) : <div class="mon-value dim">{plan?.fuelProfile.length ? '—' : 'no fuel plan'}</div>}
      </div>

      <div class={`mon-tile fuel-${fuel?.state ?? 'none'}`}>
        <div class="mon-label">EFOB {state?.route.route?.destination.ident ?? ''}</div>
        {fuel?.efobKg != null ? (
          <div class="mon-value">
            {formatMass(fuel.efobKg, units)}
            {fuel.minLandingKg !== null && <span class="mon-sub">min {formatMass(fuel.minLandingKg, units)}</span>}
          </div>
        ) : <div class="mon-value dim">—</div>}
      </div>

      {fcu.length > 0 && (
        <div class="mon-tile fcu">
          <div class="mon-label">FCU</div>
          <div class="fcu-row">
            {fcu.map(d => (
              <span class="fcu-item" key={d.id} title={d.verified ? d.label : `${d.label}: unverified - ${d.notes ?? 'not checked in the cockpit yet'}`}>
                <span class="fcu-label">{d.label}{!d.verified && <sup class="unv">?</sup>}</span>
                <span class="fcu-val">{formatReadout(d, values[d.id] ?? null, live ? ro?.display?.[d.id] : undefined)}</span>
              </span>
            ))}
            {flags.map(d => (
              <span key={d.id} class={`fcu-flag${(values[d.id] ?? 0) !== 0 ? ' on' : ''}`} title={d.verified ? d.label : `${d.label}: unverified`}>
                {d.label}{!d.verified && <sup class="unv">?</sup>}
              </span>
            ))}
          </div>
        </div>
      )}

      {alerts.length > 0 && (
        <div class="mon-tile alerts">
          {alerts.map(d => (
            <span key={d.id} class={`master ${d.alert}${(values[d.id] ?? 0) !== 0 ? ' lit' : ''}`}>{d.label}</span>
          ))}
        </div>
      )}
    </section>
  );
}
