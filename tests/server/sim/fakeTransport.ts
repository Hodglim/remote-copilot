import type { ClientDataTransport } from '../../../src/server/sim/mobiflight';

/** In-memory MobiFlight client-data transport for unit tests. */
export class FakeTransport implements ClientDataTransport {
  private readonly ids = new Map<string, number>();
  private readonly names = new Map<number, string>();
  readonly sizes = new Map<string, number>();
  readonly writes: { area: string; s: string }[] = [];
  readonly floatCounts = new Map<string, number>();
  private readonly stringCbs = new Map<number, ((s: string) => void)[]>();
  private readonly floatCbs = new Map<number, ((i: number, v: number) => void)[]>();

  createArea(name: string, size: number): Promise<number> {
    let id = this.ids.get(name);
    if (id === undefined) {
      id = this.ids.size + 10;
      this.ids.set(name, id); this.names.set(id, name); this.sizes.set(name, size);
    }
    return Promise.resolve(id);
  }
  writeString(areaId: number, s: string): void { this.writes.push({ area: this.names.get(areaId)!, s }); }
  onString(areaId: number, cb: (s: string) => void): void {
    this.stringCbs.set(areaId, [...(this.stringCbs.get(areaId) ?? []), cb]);
  }
  defineFloats(areaId: number, count: number): void { this.floatCounts.set(this.names.get(areaId)!, count); }
  onFloat(areaId: number, cb: (index: number, value: number) => void): void {
    this.floatCbs.set(areaId, [...(this.floatCbs.get(areaId) ?? []), cb]);
  }

  // test helpers
  written(area: string): string[] { return this.writes.filter(w => w.area === area).map(w => w.s); }
  respond(area: string, s: string): void {
    const id = this.ids.get(area);
    if (id !== undefined) for (const cb of this.stringCbs.get(id) ?? []) cb(s);
  }
  stringHandlerCount(area: string): number {
    const id = this.ids.get(area);
    return id === undefined ? 0 : (this.stringCbs.get(id) ?? []).length;
  }
  float(area: string, i: number, v: number): void {
    const id = this.ids.get(area);
    if (id !== undefined) for (const cb of this.floatCbs.get(id) ?? []) cb(i, v);
  }
}
