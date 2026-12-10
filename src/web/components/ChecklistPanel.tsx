import type { ChecklistsState } from '../../shared/types';
import type { ClientMsg } from '../../shared/protocol';

export interface ChecklistPanelProps {
  checklists: ChecklistsState | null;
  online: boolean;
  /** true when sim is connected and online; when false auto dots are neutral. */
  live: boolean;
  send: (m: ClientMsg) => void;
  /** Rendered inside the side panel's tabs rather than as its own grid area. */
  embedded?: boolean;
}

export function ChecklistPanel({ checklists, online, live, send, embedded }: ChecklistPanelProps) {
  const outer = embedded ? '' : 'area checklists panel ';
  if (!checklists || checklists.lists.length === 0) {
    return <section class={`${outer}placeholder`}>{checklists ? 'No checklists loaded' : 'Waiting for data…'}</section>;
  }
  const reset = () => {
    if (window.confirm('Reset all checklists? This clears every tick for both pilots.')) send({ type: 'resetChecklists' });
  };
  return (
    <section class={`${outer}checklist-panel`}>
      <div class="cl-top">
        <h3 class="ctl-group-title">Checklists</h3>
        <button type="button" class="cl-reset" disabled={!online} onClick={reset}>Reset all</button>
      </div>
      {checklists.lists.map((l) => {
        const active = l.id === checklists.activeId;
        return (
          <div class={`cl-list${active ? ' active' : ''}`} key={l.id} data-list={l.id}>
            <button
              type="button"
              class="cl-title"
              aria-expanded={active}
              disabled={!online}
              onClick={() => send({ type: 'activateChecklist', listId: l.id })}
            >
              <span>{l.title}</span>
              {l.complete && <span class="cl-done" aria-label="complete">✓</span>}
            </button>
            {active && (
              <ul class="cl-items">
                {l.items.map((it, i) => {
                  const dot = live && it.auto !== 'none' ? it.auto : 'none';
                  return (
                    <li key={i} class={`cl-item${it.ticked ? ' ticked' : ''}`}>
                      <label>
                        <input
                          type="checkbox"
                          checked={it.ticked}
                          disabled={!online}
                          onChange={() => send({ type: 'tick', listId: l.id, index: i, ticked: !it.ticked })}
                        />
                        <span class="cl-challenge">{it.challenge}</span>
                        <span class="cl-leader" aria-hidden="true" />
                        <span class="cl-response">{it.response}</span>
                        {it.auto !== 'none' && (
                          <span
                            class={`cl-dot auto-${dot}`}
                            title={dot === 'match' ? 'Sim matches' : dot === 'mismatch' ? 'Sim does not match' : 'Auto-check unavailable'}
                          />
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}
