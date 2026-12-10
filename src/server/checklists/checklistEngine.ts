import { EventEmitter } from 'node:events';
import type { ChecklistDef, AutoCheck } from '../config/checklists';
import type { ChecklistsState, ChecklistItemView, Result, Telemetry } from '../../shared/types';

export interface Lookup { control(id: string): string | null; telemetry(): Telemetry | null }

interface Row { def: ChecklistDef; ticked: boolean[] }

export class ChecklistEngine extends EventEmitter<{ changed: [] }> {
  private rows: Row[];
  private activeId: string | null;

  constructor(lists: ChecklistDef[], private readonly lookup: Lookup) {
    super();
    this.rows = ChecklistEngine.fresh(lists);
    this.activeId = this.rows[0]?.def.id ?? null;
  }

  private static fresh(lists: ChecklistDef[]): Row[] {
    return lists.map(def => ({ def, ticked: def.items.map(() => false) }));
  }

  view(): ChecklistsState {
    return {
      activeId: this.activeId,
      lists: this.rows.map(r => ({
        id: r.def.id,
        title: r.def.title,
        complete: r.ticked.every(Boolean),
        items: r.def.items.map((it, ii): ChecklistItemView => ({
          challenge: it.challenge,
          response: it.response,
          ticked: r.ticked[ii] ?? false,
          auto: this.evaluate(it.autoCheck),
        })),
      })),
    };
  }

  /** Emits 'changed' only when a tick actually changes state. */
  tick(listId: string, index: number, ticked: boolean): Result {
    const row = this.rows.find(r => r.def.id === listId);
    if (!row) return { ok: false, error: `Unknown checklist "${listId}"` };
    if (!Number.isInteger(index) || index < 0 || index >= row.ticked.length) {
      return { ok: false, error: `Item index ${index} out of range for checklist "${listId}"` };
    }
    if (row.ticked[index] === ticked) return { ok: true };
    row.ticked[index] = ticked;
    if (ticked && this.activeId === listId && row.ticked.every(Boolean)) {
      this.activeId = this.nextIncomplete(row);
    }
    this.emit('changed');
    return { ok: true };
  }

  activate(listId: string): Result {
    if (!this.rows.some(r => r.def.id === listId)) return { ok: false, error: `Unknown checklist "${listId}"` };
    this.activeId = listId;
    this.emit('changed');
    return { ok: true };
  }

  reset(): void {
    this.rows = ChecklistEngine.fresh(this.rows.map(r => r.def));
    this.activeId = this.rows[0]?.def.id ?? null;
    this.emit('changed');
  }

  private nextIncomplete(from: Row): string | null {
    const start = this.rows.indexOf(from);
    const n = this.rows.length;
    for (let k = 1; k <= n; k++) {
      const r = this.rows[(start + k) % n];
      if (r && !r.ticked.every(Boolean)) return r.def.id;
    }
    return null;
  }

  private evaluate(ac: AutoCheck | undefined): ChecklistItemView['auto'] {
    if (!ac) return 'none';
    if ('control' in ac) {
      const v = this.lookup.control(ac.control);
      if (v === null) return 'none';
      return ac.equals.includes(v) ? 'match' : 'mismatch';
    }
    const t = this.lookup.telemetry();
    if (!t) return 'none';
    const v = t[ac.telemetry];
    if (typeof v !== 'number' || Number.isNaN(v)) return 'none';
    if (ac.min !== undefined && v < ac.min) return 'mismatch';
    if (ac.max !== undefined && v > ac.max) return 'mismatch';
    return 'match';
  }
}
