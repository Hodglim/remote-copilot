import { EventEmitter } from 'node:events';

/**
 * MobiFlight WASM module client-data protocol.
 * Verified against github.com/MobiFlight/MobiFlight-WASM-Module (src/Sources/Code/Module.cpp, README.md):
 * - default channels "MobiFlight.Command" / "MobiFlight.Response", 1024-byte NUL-terminated strings
 * - "MF.Clients.Add.<name>" → response "MF.Clients.Add.<name>.Finished" on the default response channel,
 *   after which "<name>.Command", "<name>.Response" (1024 B) and "<name>.LVars" (4096 B) exist
 * - "MF.SimVars.Add.<rpn>" registers float var i (float32 at offset i*4, in add order); "MF.SimVars.Clear"
 *   zeroes every registered var's slot then forgets them; "MF.SimVars.Set.<rpn>" executes code;
 *   "MF.Ping" → "MF.Pong" on the client's response channel.
 * - The WASM reads its command channel with the CHANGED flag, so an identical repeated command is ignored:
 *   follow commands that may repeat with "MF.DummyCmd" (an unknown command the module ignores).
 * - All areas are created by the WASM module; clients only map names to IDs.
 *
 * Lost-Pong recovery: every sync arms a timeout. If the fencing Pong doesn't arrive in time the client
 * emits 'stale' (watched values can no longer be trusted — the owner must show them as unknown) and re-sends
 * the sync batch; after `maxSyncRetries` resyncs without a Pong it emits 'lost' and becomes not ready, so the
 * owner re-handshakes with connect(). Values stay withheld until a sync is fenced again.
 */
export const MF_MESSAGE_SIZE = 1024;
export const MF_LVARS_AREA_SIZE = 4096;
export const MF_MAX_VARS = MF_LVARS_AREA_SIZE / 4;
export const MF_DEFAULT_COMMAND = 'MobiFlight.Command';
export const MF_DEFAULT_RESPONSE = 'MobiFlight.Response';
const DUMMY = 'MF.DummyCmd';
export const MF_SYNC_TIMEOUT_MS = 3_000;
export const MF_MAX_SYNC_RETRIES = 2;

export interface MobiFlightOptions {
  /** How long a sync may wait for its Pong before it is considered lost. */
  syncTimeoutMs?: number;
  /** Resyncs attempted after a lost Pong before giving up ('lost', not ready). */
  maxSyncRetries?: number;
}

export interface ClientDataTransport {
  /** Maps a client-data area name to an ID (the MobiFlight WASM creates every area itself). */
  createArea(name: string, size: number): Promise<number>;
  /** Writes a fixed 1024-byte, NUL-padded string. */
  writeString(areaId: number, s: string): void;
  /** Delivers every string written to the area. */
  onString(areaId: number, cb: (s: string) => void): void;
  /** Ensures float32 slots 0..count-1 (offset i*4) are requested, CHANGED-only. */
  defineFloats(areaId: number, count: number): void;
  onFloat(areaId: number, cb: (index: number, value: number) => void): void;
}

interface Areas { command: number; response: number; lvars: number }

/** Float32 carries ~7 significant digits; drop the binary noise (0.10000000149 → 0.1). */
const clean = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(7)) : v);

export class MobiFlightClient extends EventEmitter<{
  value: [rpn: string, value: number];
  ready: [];
  /** A sync's Pong timed out: previously emitted values are no longer trustworthy. */
  stale: [];
  /** Gave up after repeated lost Pongs: not ready until connect() succeeds again. */
  lost: [];
}> {
  private defaultCmd: number | null = null;
  /** Client channel IDs, mapped and subscribed once; reused by a re-handshake. */
  private clientAreas: Areas | null = null;
  private connecting: Promise<void> | null = null;
  private resolveConnect: (() => void) | null = null;
  private areas: Areas | null = null;
  private rpns: string[] = [];
  /** Mirror of the LVars area as last delivered (the area is all-zero right after MF.SimVars.Clear). */
  private area: number[] = [];
  /** Syncs (Clear…Add…Ping) sent but not yet answered by Pong; values are withheld while > 0. */
  private pendingSyncs = 0;
  private definedFloats = 0;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  /** Consecutive sync timeouts since the last Pong. */
  private syncFailures = 0;
  private readonly syncTimeoutMs: number;
  private readonly maxSyncRetries: number;

  constructor(private readonly t: ClientDataTransport, private readonly clientName = 'RemoteCopilot', opts: MobiFlightOptions = {}) {
    super();
    this.syncTimeoutMs = opts.syncTimeoutMs ?? MF_SYNC_TIMEOUT_MS;
    this.maxSyncRetries = opts.maxSyncRetries ?? MF_MAX_SYNC_RETRIES;
  }

  get isReady(): boolean { return this.areas !== null; }

  /** Registers the client; resolves on "MF.Clients.Add.<name>.Finished". Calling again while pending re-sends the handshake. */
  connect(): Promise<void> {
    if (this.areas) return Promise.resolve();
    if (this.connecting) {
      if (this.defaultCmd !== null) this.sendHandshake();
      return this.connecting;
    }
    this.connecting = new Promise<void>((resolve, reject) => {
      this.resolveConnect = resolve;
      void (async () => {
        if (this.defaultCmd === null) {
          const cmd = await this.t.createArea(MF_DEFAULT_COMMAND, MF_MESSAGE_SIZE);
          const resp = await this.t.createArea(MF_DEFAULT_RESPONSE, MF_MESSAGE_SIZE);
          this.t.onString(resp, s => this.onDefaultResponse(s));
          this.defaultCmd = cmd;
        }
        this.sendHandshake();
      })().catch((e: unknown) => {
        this.connecting = null;
        this.resolveConnect = null;
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
    return this.connecting;
  }

  /** Replaces the watched list: index i of the LVars area ↔ rpns[i]. */
  setWatched(rpns: string[]): void {
    const ok: string[] = [];
    for (const r of rpns) {
      if (`MF.SimVars.Add.${r}`.length >= MF_MESSAGE_SIZE) console.warn(`MobiFlight: RPN too long, not watched: ${r.slice(0, 60)}…`);
      else ok.push(r);
    }
    if (ok.length > MF_MAX_VARS) console.warn(`MobiFlight: only the first ${MF_MAX_VARS} of ${ok.length} watched vars are read`);
    this.rpns = ok.slice(0, MF_MAX_VARS);
    if (this.areas) this.sync();
  }

  /** Runs RPN code in the sim. Throws if the client isn't registered yet. */
  execute(rpn: string): void {
    if (!this.areas) throw new Error('MobiFlight not ready');
    const cmd = `MF.SimVars.Set.${rpn}`;
    if (cmd.length >= MF_MESSAGE_SIZE) throw new Error('RPN too long for MobiFlight');
    this.t.writeString(this.areas.command, cmd);
    this.t.writeString(this.areas.command, DUMMY);
  }

  /** Stops the sync timer and drops every listener (the owner is tearing the connection down). */
  dispose(): void {
    this.clearSyncTimer();
    this.areas = null;
    this.removeAllListeners();
  }

  // ---- internals ----

  private sendHandshake(): void {
    // Dummy first: the default command channel is CHANGED-filtered and may still hold our previous Add.
    this.t.writeString(this.defaultCmd!, DUMMY);
    this.t.writeString(this.defaultCmd!, `MF.Clients.Add.${this.clientName}`);
  }

  private onDefaultResponse(s: string): void {
    if (s !== `MF.Clients.Add.${this.clientName}.Finished` || this.areas || this.resolveConnect === null) return;
    const resolve = this.resolveConnect;
    this.resolveConnect = null;
    void (async () => {
      if (!this.clientAreas) {
        const command = await this.t.createArea(`${this.clientName}.Command`, MF_MESSAGE_SIZE);
        const response = await this.t.createArea(`${this.clientName}.Response`, MF_MESSAGE_SIZE);
        const lvars = await this.t.createArea(`${this.clientName}.LVars`, MF_LVARS_AREA_SIZE);
        this.t.onString(response, r => this.onClientResponse(r));
        this.t.onFloat(lvars, (i, v) => this.onFloat(i, v));
        this.clientAreas = { command, response, lvars };
      }
      this.areas = this.clientAreas;
      this.connecting = null;
      this.pendingSyncs = 0;
      this.syncFailures = 0;
      this.sync();
      this.emit('ready');
      resolve();
    })().catch((e: unknown) => console.error('MobiFlight: failed to map client areas:', e));
  }

  /** Clear + re-add every watched var, fenced by a Ping so we know when the area is consistent again. */
  private sync(): void {
    const a = this.areas!;
    if (this.rpns.length > this.definedFloats) {
      this.t.defineFloats(a.lvars, this.rpns.length);
      this.definedFloats = this.rpns.length;
    }
    this.pendingSyncs++;
    this.t.writeString(a.command, 'MF.SimVars.Clear');
    for (const r of this.rpns) this.t.writeString(a.command, `MF.SimVars.Add.${r}`);
    this.t.writeString(a.command, 'MF.Ping');
    this.armSyncTimer();
  }

  /** (Re)starts the Pong deadline for the newest outstanding sync. */
  private armSyncTimer(): void {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => this.onSyncTimeout(), this.syncTimeoutMs);
    this.syncTimer.unref?.();
  }

  private clearSyncTimer(): void {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = null;
  }

  private onSyncTimeout(): void {
    this.syncTimer = null;
    if (!this.areas || this.pendingSyncs === 0) return;
    this.syncFailures++;
    this.emit('stale');
    // Keep counting the outstanding Pongs. Pongs carry no ID, so if we reset here a merely LATE Pong would
    // fence the resync early and release the resync's Clear zeros as real readings. Kept, a late Pong only
    // settles its own sync; a truly lost one leaves the count high → more timeouts → 'lost' → re-handshake
    // (which resets the count). Cost: ~maxSyncRetries × timeout of "unknown", never a false value.
    if (this.syncFailures > this.maxSyncRetries) {
      console.warn(`MobiFlight: no Pong after ${this.syncFailures} syncs; treating the module as not ready`);
      this.areas = null;
      this.emit('lost');
      return;
    }
    console.warn('MobiFlight: sync Pong timed out; re-sending the watch list');
    this.sync();
  }

  private onClientResponse(s: string): void {
    if (s !== 'MF.Pong' || this.pendingSyncs === 0 || !this.areas) return;
    this.pendingSyncs--;
    if (this.pendingSyncs > 0) return;
    this.clearSyncTimer();
    this.syncFailures = 0;
    // Clear zeroed the area and each Add wrote its value; CHANGED-only delivery means an unchanged
    // slot is still what we last saw (or zero), so the mirror now holds every watched value.
    this.rpns.forEach((r, i) => this.emit('value', r, clean(this.area[i] ?? 0)));
  }

  private onFloat(i: number, v: number): void {
    this.area[i] = v;
    if (this.areas && this.pendingSyncs === 0 && i < this.rpns.length) this.emit('value', this.rpns[i]!, clean(v));
  }
}
