import { useEffect, useState } from 'preact/hooks';
import type { AppState } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';
import { controlView, type ControlView } from '../logic/controlView';

const BADGE_TEXT = { pending: '…', failed: "Didn't take — check cockpit", unknown: 'State unknown — check cockpit' } as const;
const ERROR_MS = 4000;

function hideUnverified(): boolean {
  try { return new URLSearchParams(location.search).has('hideUnverified'); } catch { return false; }
}

function Readout({ v }: { v: ControlView }) {
  const cur = v.positions.find((p) => p.active);
  return (
    <div class="ctl ctl-readout" data-control={v.id}>
      <div class="ctl-head">
        <span class="ctl-label">{v.label}</span>
        <span class="chip-readout">readout</span>
        {v.unverified && !hideUnverified() && <span class="chip-unverified">unverified</span>}
      </div>
      <div class={`readout-value${cur ? '' : ' unknown'}`} aria-live="polite">{cur ? cur.label : '—'}</div>
    </div>
  );
}

function Control({ v, kind, send }: { v: ControlView; kind: string; send: (m: ClientMsg) => void }) {
  if (v.indicator) return <Readout v={v} />;
  return (
    <div class={`ctl ctl-${kind}${v.indicator ? ' ctl-indicator' : ''}`} data-control={v.id}>
      <div class="ctl-head">
        <span class="ctl-label">{v.label}</span>
        {v.unverified && !hideUnverified() && <span class="chip-unverified">unverified</span>}
        {v.badge && <span class={`ctl-badge badge-${v.badge}`} role={v.badge === 'failed' ? 'alert' : undefined}>{BADGE_TEXT[v.badge]}</span>}
      </div>
      <div class="ctl-positions" role={v.indicator ? undefined : 'group'}>
        {v.positions.map((p) => {
          const cls = `pos${p.active ? ' active' : ''}${p.pendingTarget ? ' target' : ''}`;
          return v.indicator ? (
            <span key={p.value} class={`${cls} lamp`}>{p.label}</span>
          ) : (
            <button
              key={p.value}
              type="button"
              class={cls}
              disabled={!p.clickable}
              aria-pressed={v.known ? p.active : undefined}
              onClick={() => send({ type: 'setControl', id: v.id, value: p.value })}
            >{p.label}</button>
          );
        })}
      </div>
    </div>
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

  const groups: { name: string; items: { v: ControlView; kind: string }[] }[] = [];
  for (const def of state.controls.defs) {
    const v = controlView(def, state.controls.states[def.id], live);
    let g = groups.find((x) => x.name === def.group);
    if (!g) groups.push((g = { name: def.group, items: [] }));
    g.items.push({ v, kind: def.kind });
  }

  return (
    <section class="area controls panel controls-panel">
      {shown && <div class="ctl-toast" role="alert">{shown.message}</div>}
      {groups.map((g) => (
        <div class="ctl-group" key={g.name}>
          <h3 class="ctl-group-title">{g.name}</h3>
          {g.items.map((i) => <Control key={i.v.id} v={i.v} kind={i.kind} send={send} />)}
        </div>
      ))}
    </section>
  );
}
