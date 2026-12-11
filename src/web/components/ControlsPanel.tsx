import { useEffect, useState } from 'preact/hooks';
import type { AppState } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';
import { GroupIcon } from './GroupIcon';
import { controlView, type ControlView } from '../logic/controlView';

const BADGE_TEXT = { pending: '…', failed: "Didn't take — check cockpit", unknown: 'State unknown — check cockpit' } as const;
const ERROR_MS = 4000;
/** A lever moving through the cockpit passes through in-between values; only warn if unknown persists. */
const UNKNOWN_BADGE_DELAY_MS = 750;
/** Most commands confirm within a fraction of a second; only say "waiting" if it takes longer. */
const PENDING_BADGE_DELAY_MS = 750;
/**
 * Selected positions that mean "off / stowed / inactive" get a quiet fill; every other selected position is
 * an "on / armed / active" state and gets green. Presentation only — never affects what is read or sent.
 */
const NEUTRAL_VALUES = new Set(['OFF', 'DISARM', 'DISARMED', 'RET', 'UP', '0', 'STBY']);

/** True only once `flag` has stayed true for `ms`; drops immediately when `flag` goes false. */
function useSustained(flag: boolean, ms: number): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!flag) { setOn(false); return; }
    const t = setTimeout(() => setOn(true), ms);
    return () => clearTimeout(t);
  }, [flag, ms]);
  return flag && on;
}

function hideUnverified(): boolean {
  try { return new URLSearchParams(location.search).has('hideUnverified'); } catch { return false; }
}

const Unverified = ({ v }: { v: ControlView }) =>
  v.unverified && !hideUnverified() ? <span class="chip-unverified" title="Not yet confirmed in the cockpit">?</span> : null;

const ReadoutValue = ({ v }: { v: ControlView }) => {
  const cur = v.positions.find((p) => p.active);
  return <span class={`readout-value${cur ? '' : ' unknown'}`} aria-live="polite">{cur ? cur.label : '—'}</span>;
};

/** A readout attached to a control: one quiet status line under it. */
function Status({ v }: { v: ControlView }) {
  return (
    <div class="ctl-status" data-control={v.id}>
      <span class="ctl-status-label">{v.label}</span>
      <ReadoutValue v={v} />
      <Unverified v={v} />
    </div>
  );
}

/** A readout with no control to sit under: a row with its value as text. */
function Readout({ v }: { v: ControlView }) {
  return (
    <div class="ctl-item ctl-readout" data-control={v.id}>
      <span class="ctl-label">{v.label}<Unverified v={v} /></span>
      <ReadoutValue v={v} />
    </div>
  );
}

function Control({ v, statuses, send }: { v: ControlView; statuses: ControlView[]; send: (m: ClientMsg) => void }) {
  const unknownSustained = useSustained(v.badge === 'unknown', UNKNOWN_BADGE_DELAY_MS);
  const pendingSustained = useSustained(v.badge === 'pending', PENDING_BADGE_DELAY_MS);
  // Positions never light while unknown; the warning/waiting text only appears if the state persists,
  // so normal sub-second transitions don't flicker (the pulsing target already shows "waiting").
  const badge = (v.badge === 'unknown' && !unknownSustained) || (v.badge === 'pending' && !pendingSustained) ? null : v.badge;
  return (
    <div class="ctl-item" data-control={v.id}>
      <span class="ctl-label">{v.label}<Unverified v={v} /></span>
      <div class="ctl-seg" role="group" aria-label={v.label}>
        {v.positions.map((p) => {
          const tone = p.active ? (NEUTRAL_VALUES.has(p.value) ? ' sel-neutral' : ' sel-on') : '';
          return (
            <button
              key={p.value}
              type="button"
              class={`pos${p.active ? ' active' : ''}${tone}${p.pendingTarget ? ' target' : ''}`}
              disabled={!p.clickable}
              title={p.blocked}
              aria-pressed={v.known ? p.active : undefined}
              onClick={() => send({ type: 'setControl', id: v.id, value: p.value })}
            >{p.label}</button>
          );
        })}
      </div>
      {badge && <span class={`ctl-badge badge-${badge}`} role={badge === 'failed' ? 'alert' : undefined}>{BADGE_TEXT[badge]}</span>}
      {statuses.map((s) => <Status key={s.id} v={s} />)}
    </div>
  );
}

interface Group { name: string; views: ControlView[] }

/**
 * Stacks groups into columns. With `columns`, each listed column is used in order and any group it leaves
 * out goes in a final column (so a control is never hidden). Without it: one column per group.
 */
function arrangeColumns(groups: Group[], columns: string[][] | undefined): Group[][] {
  if (!columns) return groups.map((g) => [g]);
  const byName = new Map(groups.map((g) => [g.name, g]));
  const placed = new Set<string>();
  const out: Group[][] = [];
  for (const names of columns) {
    const col = names.flatMap((n) => { const g = byName.get(n); if (g) placed.add(n); return g ? [g] : []; });
    if (col.length) out.push(col);
  }
  const rest = groups.filter((g) => !placed.has(g.name));
  if (rest.length) out.push(rest);
  return out;
}

function GroupSection({ g, send }: { g: Group; send: (m: ClientMsg) => void }) {
  const ids = new Set(g.views.map((v) => v.id));
  // A readout attached to a control in this group renders under it; otherwise (target absent) as its own row.
  const attached = (v: ControlView) => v.attachTo !== undefined && ids.has(v.attachTo);
  return (
    <section class="ctl-group" aria-label={g.name}>
      <h3 class="ctl-group-title"><GroupIcon name={g.name} />{g.name}</h3>
      {g.views.filter((v) => !attached(v)).map((v) =>
        v.indicator
          ? <Readout key={v.id} v={v} />
          : <Control key={v.id} v={v} statuses={g.views.filter((s) => attached(s) && s.attachTo === v.id)} send={send} />,
      )}
    </section>
  );
}

export interface ControlsPanelProps {
  state: AppState | null;
  live: boolean;
  send: (m: ClientMsg) => void;
  lastError: { message: string; at: number } | null;
}

export function ControlsPanel({ state, live, send, lastError }: ControlsPanelProps) {
  const [shown, setShown] = useState<{ message: string; at: number } | null>(null);
  useEffect(() => {
    if (!lastError) return;
    setShown(lastError);
    const t = setTimeout(() => setShown(null), ERROR_MS);
    return () => clearTimeout(t);
  }, [lastError]);

  if (!state) return <section class="area controls panel placeholder">Waiting for data…</section>;
  if (state.aircraft.mapId === null) {
    return <section class="area controls panel placeholder">No control map for {state.aircraft.title ?? 'this aircraft'}</section>;
  }

  const { defs, states } = state.controls;
  const lookup = {
    value: (id: string) => (live ? states[id]?.value ?? null : null),
    label: (id: string) => defs.find((d) => d.id === id)?.label ?? id,
  };
  const groups: Group[] = [];
  for (const def of defs) {
    let g = groups.find((x) => x.name === def.group);
    if (!g) groups.push((g = { name: def.group, views: [] }));
    g.views.push(controlView(def, states[def.id], live, lookup));
  }

  return (
    <section class="area controls panel controls-board">
      {shown && <div class="ctl-toast" role="alert">{shown.message}</div>}
      <div class="ctl-cols">
        {arrangeColumns(groups, state.controls.columns).map((col, i) => (
          <div class="ctl-col" key={i}>
            {col.map((g) => <GroupSection key={g.name} g={g} send={send} />)}
          </div>
        ))}
      </div>
    </section>
  );
}
