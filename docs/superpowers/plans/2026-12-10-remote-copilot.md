# Remote Copilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A password-protected browser dashboard, served from Darren's PC, that gives a remote Pilot Monitoring live flight data, a live SimBrief route map, two-way A380 controls, and shared checklists.

**Architecture:** A Node.js/TypeScript server owns all shared state. It talks to MSFS 2024 through a `SimSource` interface: a real implementation using `node-simconnect` for telemetry and the MobiFlight WASM module for every control read/write (all expressed as RPN calculator code), and a mock implementation for building without the sim. Browsers are thin Preact views fed by a WebSocket: a full snapshot on connect, then partial updates.

**Tech Stack:** Node 22 LTS, TypeScript, Fastify (+ `@fastify/websocket`, `@fastify/static`, `@fastify/cookie`), `node-simconnect`, `yaml`, `zod`, Vite + Preact, Leaflet + OpenStreetMap tiles, Vitest (+ jsdom for web logic).

**Spec:** `docs/superpowers/specs/2026-12-10-remote-copilot-design.md`

## Global Constraints

- Host: Windows 10, MSFS 2024, iniBuilds A380 Airliner (v1.0.6+), MobiFlight WASM module (MSFS 2024 build) in Community folder.
- Free tools and dependencies only.
- Telemetry broadcast to clients at most 4 Hz (every 250 ms).
- Default command confirmation timeout 1000 ms, overridable per control (`confirmTimeoutMs`).
- Flaps lever positions exactly: `0`, `1`, `2`, `3`, `FULL`.
- The UI never displays a control state that wasn't read from the sim. Unread/unknown = shown as unknown.
- Every HTTP route except `/login` and every WebSocket connection requires a valid session, including on localhost.
- Secrets (password, session secret, SimBrief username) live in `config/local.yaml`, which is gitignored; `config/local.example.yaml` is committed.
- Control wiring lives only in `config/aircraft/*.yaml`. No control-specific code.
- Checklist ticking is always manual; auto-check only colours items.

## Review Focus

1. **Sim not running at startup / MSFS closed mid-flight.** Expect a banner, disabled controls, auto-reconnect, no crash, and pending commands cleared. Test: Task 4 `rejects commands and clears pending when sim disconnects`; Task 8 `broadcasts sim disconnected`.
2. **Both users click the same control at once, or one user clicks repeatedly while pending.** The last command wins, there is exactly one pending timer, and nothing gets stuck in pending. Test: Task 4 `second command replaces pending target and timer`.
3. **Aircraft changes mid-session (a different plane, or none).** The control map switches or controls are disabled, pending is cleared, and auto-checks on missing controls show `none` (not amber). Tests: Task 4 `switching aircraft clears states`; Task 5 `autoCheck on unknown control is none`.
4. **A browser drops and reconnects (tunnel hiccup, laptop sleep).** The client reconnects with backoff and gets a full snapshot; the UI shows "offline" meanwhile. Tests: Task 8 `new client receives snapshot`; Task 9 `store marks offline and reconnects`.
5. **SimBrief username missing, SimBrief down, or a plan with no navlog.** The map still shows the aircraft and shows the error text. Test: Task 6 `missing navlog throws SimbriefError`, `unknown user surfaces SimBrief status text`.

---

## File Structure

```
package.json, tsconfig.json, vite.config.ts, vitest.config.ts, .gitignore, README.md
config/
  local.example.yaml            password, sessionSecret, simbriefUsername, port
  aircraft/inibuilds-a380.yaml  real control map (Task 15, filled in Task 16)
  aircraft/inibuilds-a380.candidates.yaml  candidate RPN per control for mapping page
  aircraft/mock-a380.yaml       same control ids/positions, simple L-vars, for MockSim
  checklists/a380.yaml
scripts/tunnel.ps1
src/shared/types.ts             AppState, Telemetry, ControlDef, ControlState, Route, checklist views
src/shared/protocol.ts          ServerMsg, ClientMsg
src/server/config/appConfig.ts  load local.yaml
src/server/config/controlMap.ts zod schema, loader, capability derivation
src/server/config/checklists.ts zod schema, loader
src/server/sim/simSource.ts     SimSource interface + SimEvents
src/server/sim/mockSim.ts
src/server/sim/mobiflight.ts    MobiFlight client-data protocol over a Transport
src/server/sim/simconnectSim.ts real SimSource
src/server/controls/controlEngine.ts
src/server/checklists/checklistEngine.ts
src/server/simbrief/simbrief.ts
src/server/auth/auth.ts
src/server/mapping/mappingApi.ts candidates + save-to-YAML
src/server/server.ts            buildServer(deps): wiring, HTTP, WS hub
src/server/main.ts              CLI entry (--mock)
src/web/index.html, main.tsx, store.ts, App.tsx, styles.css
src/web/components/{Header,TelemetryPanel,MapView,ControlsPanel,ChecklistPanel,MappingPage}.tsx
src/web/logic/{controlView.ts,trail.ts}
tests/ mirrors src/ (tests/server/..., tests/web/...), tests/fixtures/simbrief-ofp.json
```

---

### Task 1: Scaffold, shared types, protocol

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/shared/types.ts`, `src/shared/protocol.ts`, `config/local.example.yaml`
- Test: `tests/shared/protocol.test.ts`

**Interfaces:**
- Produces (`src/shared/types.ts`):
```ts
export type SimStatus = 'connected' | 'disconnected';
export interface Telemetry { altFt: number; hdgDeg: number; iasKt: number; vsFpm: number; gsKt: number; lat: number; lon: number; trackDeg: number }
export type ControlKind = 'toggle' | 'multi' | 'lever';
export type Capability = 'full' | 'readOnly' | 'writeOnly';
export interface ControlDef { id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  positions: { value: string; label: string; settable: boolean }[]; capability: Capability; verified: boolean; notes?: string }
export interface ControlState { id: string; value: string | null; status: 'idle' | 'pending' | 'failed'; target?: string }
export interface ChecklistItemView { challenge: string; response: string; ticked: boolean; auto: 'match' | 'mismatch' | 'none' }
export interface ChecklistView { id: string; title: string; items: ChecklistItemView[]; complete: boolean }
export interface ChecklistsState { activeId: string | null; lists: ChecklistView[] }
export interface Point { ident: string; lat: number; lon: number }
export interface Route { origin: Point; destination: Point; fixes: Point[]; fetchedAt: string }
export interface RouteState { route: Route | null; error: string | null; loading: boolean }
export type Result = { ok: true } | { ok: false; error: string };   // used by control, checklist and mapping engines
export interface AppState { sim: SimStatus; aircraft: { title: string | null; mapId: string | null };
  telemetry: Telemetry | null; controls: { defs: ControlDef[]; states: Record<string, ControlState> };
  checklists: ChecklistsState; route: RouteState; clients: number }
```
- Produces (`src/shared/protocol.ts`):
```ts
export type ServerMsg =
  | { type: 'snapshot'; state: AppState }
  | { type: 'update'; partial: Partial<AppState> }   // top-level keys replace wholesale
  | { type: 'error'; message: string }
  | { type: 'mappingValues'; values: Record<string, number | null> };
export type ClientMsg =
  | { type: 'setControl'; id: string; value: string }
  | { type: 'tick'; listId: string; index: number; ticked: boolean }
  | { type: 'activateChecklist'; listId: string }
  | { type: 'resetChecklists' }
  | { type: 'reloadRoute' }
  | { type: 'mapWatch'; rpns: string[] }
  | { type: 'mapExec'; rpn: string };
export function parseClientMsg(raw: string): ClientMsg | null;  // null on bad JSON / unknown type / wrong field types (zod)
export function applyServerMsg(state: AppState | null, msg: ServerMsg): AppState | null;
```

- [ ] **Step 1:** `git init`; create `package.json` (`"type": "module"`, scripts: `dev` = server with `--mock` via `tsx watch` + `vite`, `start` = build web then `tsx src/server/main.ts`, `test` = `vitest run`), install deps listed in Tech Stack plus `tsx`, `ws` (test client), `@types/leaflet`, `jsdom`. `.gitignore`: `node_modules`, `dist`, `config/local.yaml`.
- [ ] **Step 2: Write failing tests** in `tests/shared/protocol.test.ts`:
  - `parseClientMsg accepts setControl`: `parseClientMsg('{"type":"setControl","id":"gear","value":"UP"}')` deep-equals the object.
  - `parseClientMsg rejects garbage`: returns `null` for `'nope'`, `'{"type":"drop_tables"}'`, `'{"type":"tick","listId":"a","index":"x","ticked":true}'`.
  - `applyServerMsg snapshot replaces state`, `applyServerMsg update merges top-level keys` (update `{sim:'disconnected'}` leaves `telemetry` untouched), `applyServerMsg update on null state returns null`.
- [ ] **Step 3:** Run `npx vitest run tests/shared` — expect FAIL (module not found).
- [ ] **Step 4:** Implement both files.
- [ ] **Step 5:** Run `npx vitest run tests/shared` — expect PASS.
- [ ] **Step 6:** Commit `feat: scaffold project with shared types and protocol`.

---

### Task 2: Config loaders (app config, control maps, checklists)

**Files:**
- Create: `src/server/config/appConfig.ts`, `src/server/config/controlMap.ts`, `src/server/config/checklists.ts`, `config/aircraft/mock-a380.yaml`
- Test: `tests/server/config/*.test.ts`

**Interfaces:**
- Produces:
```ts
// appConfig.ts
export interface AppConfig { password: string; sessionSecret: string; simbriefUsername: string | null; port: number }
export function loadAppConfig(path = 'config/local.yaml'): AppConfig;   // port default 8080; throws with clear message if password/sessionSecret missing
// controlMap.ts
export interface PositionDef { value: string; label: string; raw?: number | [number, number]; set?: string }
export interface ControlEntry { id: string; label: string; group: string; kind: ControlKind; display: 'switch' | 'indicator';
  read?: string; positions: PositionDef[]; confirmTimeoutMs: number; verified: boolean; notes?: string }
export interface ControlMap { id: string; match: string[]; controls: ControlEntry[]; file: string }
export function loadControlMaps(dir = 'config/aircraft'): ControlMap[];  // loads *.yaml except *.candidates.yaml
export function capabilityOf(c: ControlEntry): Capability;
export function toDef(c: ControlEntry): ControlDef;
export function findMap(maps: ControlMap[], title: string | null): ControlMap | null; // case-insensitive substring of any `match`
// checklists.ts
export type AutoCheck = { control: string; equals: string[] } | { telemetry: keyof Telemetry; min?: number; max?: number };
export interface ChecklistDef { id: string; title: string; items: { challenge: string; response: string; autoCheck?: AutoCheck }[] }
export function loadChecklists(path = 'config/checklists/a380.yaml'): ChecklistDef[];
```
- YAML shape (control map) — `display` defaults `switch`, `confirmTimeoutMs` defaults 1000, `verified` defaults false; `equals` accepts a string or list (normalised to list):
```yaml
id: mock-a380
match: ["Mock A380"]
controls:
  - id: flaps
    label: Flaps
    group: Gear & Flaps
    kind: lever
    read: "(L:MOCK_FLAPS)"
    positions:
      - { value: "0", label: "0", raw: 0, set: "0 (>L:MOCK_FLAPS)" }
      # ... 1, 2, 3, FULL(raw 4)
```

- [ ] **Step 1: Write failing tests:**
  - `capabilityOf`: read + all positions with `set` → `full`; read, no `set` → `readOnly`; no read, `set` present → `writeOnly`.
  - `loader rejects control with neither read nor any set` (error message contains the control id and file name).
  - `loader rejects duplicate control ids` and `duplicate position values`.
  - `findMap matches title case-insensitively` (`"iniBuilds A380-800 Airliner"` with `match: ["a380"]`) and returns `null` for `null` title.
  - `loadChecklists normalises equals string to array`; rejects `autoCheck.telemetry` not a Telemetry key.
  - `loadAppConfig throws when password missing`; port defaults 8080.
  - `mock-a380.yaml loads` with controls: `gear`, `gear_actual` (indicator, read-only, raw ranges `[0,0.01]`→UP, `[0.99,1]`→DOWN, `[0.01,0.99]`→TRANSIT), `flaps`, `spoilers`, `autobrake` (DISARM/LO/2/3/HI/RTO), `beacon`, `strobe` (OFF/AUTO/ON), `landing_lights`, `nose_light` (OFF/TAXI/TO), `turnoff_lights`, plus one write-only control `seatbelts_mock` for UI testing.
- [ ] **Step 2:** Run `npx vitest run tests/server/config` — FAIL.
- [ ] **Step 3:** Implement with `yaml` + `zod`.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5:** Commit `feat: config loaders for app, control maps, checklists`.

---

### Task 3: SimSource interface and MockSim

**Files:**
- Create: `src/server/sim/simSource.ts`, `src/server/sim/mockSim.ts`
- Test: `tests/server/sim/mockSim.test.ts`

**Interfaces:**
- Produces:
```ts
export interface SimEvents { status: [SimStatus]; telemetry: [Telemetry]; aircraft: [string | null]; value: [rpn: string, value: number] }
export interface SimSource extends EventEmitter<SimEvents> {
  start(): void; stop(): Promise<void>;
  watch(owner: string, rpns: string[]): void;   // replaces this owner's set; source watches the union; emits 'value' on change and once on first read
  execute(rpn: string): Promise<void>;           // rejects if disconnected
}
export interface MockOptions { title?: string; tickMs?: number; dropWritesMatching?: RegExp; writeDelayMs?: number; route?: Route | null }
export class MockSim extends EventEmitter<SimEvents> implements SimSource { constructor(opts?: MockOptions); setRoute(r: Route | null): void; disconnect(): void; reconnect(): void }
```
- MockSim behaviour: on `start()` emits `status: connected`, `aircraft: "Mock A380"`. Holds an L-var store. `execute` understands only `<number> (>L:NAME)` (optional `, unit` inside the parens) and sets L:NAME after `writeDelayMs`; writes matching `dropWritesMatching` are silently ignored. Reads understand only `(L:NAME)` / `(L:NAME, unit)` and default to 0. Every `tickMs` (default 250) emits telemetry that flies along the route's fixes at 450 kt GS, FL350 (or circles around 51.47,-0.45 if no route). `MOCK_GEAR_ACTUAL` follows `MOCK_GEAR` over 8 s, so the indicator shows TRANSIT.

- [ ] **Step 1: Write failing tests** (Vitest fake timers):
  - `emits connected and aircraft on start`.
  - `execute sets L-var and emits value for watched rpn`: watch `owner1` `['(L:MOCK_BEACON)']`, execute `'1 (>L:MOCK_BEACON)'`, expect `value` event `('(L:MOCK_BEACON)', 1)`.
  - `watch union across owners` — unwatching owner1 keeps owner2's rpn emitting.
  - `dropWritesMatching ignores write`.
  - `execute rejects when disconnected` (after `disconnect()`, also emits `status: disconnected`).
  - `telemetry advances toward next fix`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run — PASS.
- [ ] **Step 5:** Commit `feat: SimSource interface and MockSim`.

---

### Task 4: Control engine

**Files:**
- Create: `src/server/controls/controlEngine.ts`
- Test: `tests/server/controls/controlEngine.test.ts` (uses MockSim + `mock-a380.yaml`, fake timers)

**Interfaces:**
- Consumes: `SimSource`, `ControlMap`, `findMap`, `toDef` (Tasks 2–3).
- Produces:
```ts
// Result is imported from src/shared/types.ts
export class ControlEngine extends EventEmitter<{ changed: [] }> {
  constructor(sim: SimSource, maps: ControlMap[]);   // listens to sim status/aircraft/value; calls sim.watch('controls', reads)
  mapId(): string | null; defs(): ControlDef[]; states(): Record<string, ControlState>;
  valueOf(id: string): string | null;
  command(id: string, value: string): Result;
}
export function rawToValue(positions: PositionDef[], raw: number): string | null; // exact `raw` match within ±0.001, or inclusive range; first match wins; else null
```
- Rules: on value event → map raw to position; if `pending` and value === target → `idle`. `command`: errors for sim disconnected ("Sim not connected"), no map ("No control map for <title>"), unknown id, position not settable, read-only control. Write-only controls: execute and stay `idle` with `value: null` always. Full controls: set `pending` + `target`, start one timer (`confirmTimeoutMs`); on timeout → `failed` (value shows last read). A `failed` status clears to `idle` on the next read change or next command. Emits `changed` on every state change.

- [ ] **Step 1: Write failing tests:**
  - `rawToValue` handles 0.99999 → `DOWN` (raw 1) and ranges; unmatched → `null`.
  - `confirms when sim reflects target`: command beacon ON → `pending` → after write delay `idle`, value `ON`.
  - `fails after timeout when write dropped` (`dropWritesMatching: /BEACON/`): after 1000 ms → `failed`, value still `OFF`.
  - `second command replaces pending target and timer` (Review Focus 2): command flaps 1, at 500 ms command flaps 2; at 1100 ms not failed; confirms on `2`.
  - `cockpit change updates state without command`: execute directly on the mock sim → engine emits value change.
  - `write-only control never reports a value`.
  - `rejects commands and clears pending when sim disconnects` (Review Focus 1).
  - `switching aircraft clears states` (Review Focus 3): emit `aircraft: 'Some Cessna'` → `mapId()` null, `defs()` empty, command returns "No control map for Some Cessna".
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run — PASS.
- [ ] **Step 5:** Commit `feat: control engine with command confirmation`.

---

### Task 5: Checklist engine

**Files:**
- Create: `src/server/checklists/checklistEngine.ts`
- Test: `tests/server/checklists/checklistEngine.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Lookup { control(id: string): string | null; telemetry(): Telemetry | null }
export class ChecklistEngine extends EventEmitter<{ changed: [] }> {
  constructor(lists: ChecklistDef[], lookup: Lookup);  // activeId = first list
  view(): ChecklistsState;                                // auto evaluated on each call
  tick(listId: string, index: number, ticked: boolean): Result;
  activate(listId: string): Result;
  reset(): void;                                          // all unticked, activeId = first list
}
```
- Rules: list `complete` when all items ticked; ticking the last item of the active list makes the next incomplete list (in order) active (or `null` when all done). `auto`: `none` without autoCheck or when the lookup returns `null`; else `match`/`mismatch` (telemetry: `min`/`max` inclusive).

- [ ] **Step 1: Write failing tests:** `tick and complete advances to next list`; `auto match/mismatch for control`; `autoCheck on unknown control is none` (Review Focus 3); `telemetry autoCheck uses min/max`; `tick out of range returns error`; `reset clears ticks and activates first`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: checklist engine`.

---

### Task 6: SimBrief fetcher

**Files:**
- Create: `src/server/simbrief/simbrief.ts`, `tests/fixtures/simbrief-ofp.json` (trimmed real-shaped OFP: `fetch.status`, `origin`, `destination`, `navlog.fix[]` with `ident`, `pos_lat`, `pos_long` as strings)
- Test: `tests/server/simbrief/simbrief.test.ts`

**Interfaces:**
- Produces:
```ts
export class SimbriefError extends Error {}
export function parseOfp(json: unknown, now?: Date): Route;   // origin/destination from origin.icao_code/pos_lat/pos_long; fixes from navlog.fix (numbers parsed); skips fixes with ident equal to origin/destination ICAO
export async function fetchRoute(username: string | null, fetchFn?: typeof fetch): Promise<Route>;
// GET https://www.simbrief.com/api/xml.fetcher.php?username=<encoded>&json=1
```

- [ ] **Step 1: Write failing tests:** `parses fixture` (origin ICAO, fix count, numeric lat/lon); `missing navlog throws SimbriefError` (Review Focus 5); `unknown user surfaces SimBrief status text` (fake fetch returns 400 with `{fetch:{status:"Error: Unknown UserID"}}` → error message contains `Unknown UserID`); `null username throws "SimBrief username not set in config/local.yaml"`; `network failure throws SimbriefError "Could not reach SimBrief"`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: SimBrief route fetcher`.

---

### Task 7: Auth

**Files:**
- Create: `src/server/auth/auth.ts`
- Test: `tests/server/auth/auth.test.ts` (Fastify `inject`)

**Interfaces:**
- Produces:
```ts
export interface Auth { register(app: FastifyInstance): void; isAuthed(req: FastifyRequest): boolean }
export function createAuth(opts: { password: string; secret: string; maxFailures?: number; windowMs?: number }): Auth;
```
- Behaviour: `GET /login` serves a minimal inline HTML form; `POST /login` (form-encoded `password`) → on success sets signed HTTP-only `SameSite=Lax` cookie `rc_session` (random token held in an in-memory Set) and redirects to `/`; on failure redirects `/login?e=1`. Rate limit: after `maxFailures` (5) failures within `windowMs` (10 min) per client key → 429. Client key = `cf-connecting-ip` header else `req.ip`. A global `onRequest` hook redirects unauthenticated requests to `/login` (302) for page routes and returns 401 for `/api/*`. `POST /logout` clears.

- [ ] **Step 1: Write failing tests:** `unauthenticated / redirects to /login`; `wrong password redirects with e=1`; `right password sets cookie and / is allowed`; `sixth failure returns 429`; `rate limit keyed by cf-connecting-ip`; `/api/x returns 401 when unauthenticated`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: password session auth with rate limiting`.

---

### Task 8: Server wiring and WebSocket hub

**Files:**
- Create: `src/server/server.ts`, `src/server/main.ts`
- Test: `tests/server/server.test.ts` (listen on port 0, real `ws` client with session cookie obtained via `POST /login`)

**Interfaces:**
- Consumes: everything from Tasks 2–7.
- Produces:
```ts
export interface ServerDeps { config: AppConfig; sim: SimSource; maps: ControlMap[]; checklists: ChecklistDef[];
  fetchRoute: (u: string | null) => Promise<Route>; webRoot?: string; mapping?: MappingApi /* Task 14 */ }
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance>;
```
- Behaviour: WebSocket at `/ws`; reject upgrade (close 4401) without a valid session. On connect send `snapshot`; broadcast `update` with `clients` count on connect/disconnect. Telemetry: keep latest, broadcast at most every 250 ms. Control/checklist `changed` → broadcast `update` with `controls` / `checklists`. Recompute the checklist view on telemetry ticks and broadcast only if JSON changed. `aircraft` and `sim` changes broadcast. Route fetched once on start and on `reloadRoute` (`loading: true` broadcast first); errors land in `route.error`, keeping the previous route. Bad client messages → `error` message to that client only; `Result` errors are sent back the same way. Serves `webRoot` (default `dist/web`) static with SPA fallback. `main.ts`: `--mock` → `MockSim` (with route fed from route state), else `SimConnectSim` (Task 13); logs the local URL.

- [ ] **Step 1: Write failing tests:**
  - `ws without session is closed with 4401`.
  - `new client receives snapshot` (Review Focus 4) with `sim: 'connected'`, `aircraft.mapId: 'mock-a380'`, control defs present.
  - `setControl round-trip broadcasts pending then idle to both clients`.
  - `telemetry broadcast throttled to <= 4 per second` (collect for 1 s with mock `tickMs: 50`).
  - `broadcasts sim disconnected` (Review Focus 1) after `mock.disconnect()`.
  - `tick from one client appears on the other`.
  - `reloadRoute error keeps previous route and sets error`.
  - `malformed message returns error to sender only`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Run `npx tsx src/server/main.ts --mock` with a `config/local.yaml`; expect log `Remote Copilot on http://localhost:8080` and `/login` loads in a browser.
- [ ] **Step 6:** Commit `feat: server wiring and websocket hub`.

---

### Task 9: Web shell, store, header, telemetry panel

**Files:**
- Create: `vite.config.ts` (root `src/web`, out `dist/web`, dev proxy `/ws` `/api` `/login` → 8080), `src/web/index.html`, `main.tsx`, `store.ts`, `App.tsx`, `styles.css`, `components/Header.tsx`, `components/TelemetryPanel.tsx`
- Test: `tests/web/store.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Store { state: AppState | null; online: boolean; send(msg: ClientMsg): void; subscribe(fn: () => void): () => void }
export function createStore(url: string, WS?: typeof WebSocket, timers?: { setTimeout, clearTimeout }): Store;
// reconnect backoff: 1s, 2s, 4s, then 5s max; online=false while closed; on close code 4401 → location.assign('/login')
export function useStore(store: Store): Store; // Preact hook
```
- Layout per the spec sketch: header (route `ORIG → DEST`, sim status dot, client count, offline badge), left telemetry column (ALT ft with thousands separator, HDG 3-digit °, IAS kt, V/S signed, GS kt; `—` when telemetry null), centre map, right checklists, bottom controls. A sim-disconnected banner across the top. Dark cockpit-style theme, large readable numerals; stacks vertically under 900 px wide (tablet).

- [ ] **Step 1: Write failing tests** with a fake WebSocket class: `applies snapshot then update`; `store marks offline and reconnects` (Review Focus 4) — after close, `online` false, new socket created after 1000 ms, then 2000 ms; `4401 close redirects to login`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement store + components. **Step 4:** PASS.
- [ ] **Step 5:** `npm run dev`, log in, see telemetry ticking from MockSim; stop the server → offline badge; restart → recovers.
- [ ] **Step 6:** Commit `feat: web shell with live telemetry`.

---

### Task 10: Map view

**Files:**
- Create: `src/web/components/MapView.tsx`, `src/web/logic/trail.ts`
- Test: `tests/web/trail.test.ts`

**Interfaces:**
- Produces: `export function pushTrail(trail: TrailPoint[], p: TrailPoint, maxAgeMs = 600_000): TrailPoint[]` where `TrailPoint = { lat: number; lon: number; t: number }` — appends, drops points older than `p.t - maxAgeMs`, skips if within 50 m of the previous point.
- Map: Leaflet + OSM tiles (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`, attribution required). Route polyline + small labelled fix markers + origin/destination markers; fit bounds when a new route arrives. Aircraft as a rotated SVG `divIcon` (rotation = `trackDeg`). Trail polyline. A "Follow" toggle, on by default; a user `dragstart` turns it off. A "Reload route" button sends `reloadRoute`. `route.error` shown as a dismissible overlay; `route.loading` shows a spinner.

- [ ] **Step 1: Write failing tests:** `drops points older than 10 min`; `skips near-duplicate point`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** In `npm run dev`, with a SimBrief username set, the route draws and the mock aircraft flies along it; panning turns follow off.
- [ ] **Step 6:** Commit `feat: live route map`.

---

### Task 11: Controls panel

**Files:**
- Create: `src/web/components/ControlsPanel.tsx`, `src/web/logic/controlView.ts`
- Test: `tests/web/controlView.test.ts`

**Interfaces:**
- Produces:
```ts
export interface ControlView { id: string; label: string; positions: { value: string; label: string; active: boolean; clickable: boolean }[];
  badge: 'pending' | 'failed' | 'unknown' | null; unverified: boolean; indicator: boolean }
export function controlView(def: ControlDef, st: ControlState | undefined, simConnected: boolean): ControlView;
```
- Rules: `active` = position equals the read `value` (never `target`). `clickable` = sim connected && capability ≠ readOnly && position settable && display ≠ indicator. Badge: `pending` → "…"; `failed` → "Didn't take — check cockpit"; write-only → `unknown` ("State unknown — check cockpit"); full control with `value: null` → `unknown`. The pending target position gets a pulsing outline. Grouped by `group`, in file order. An "unverified" chip is shown when `!verified` unless the URL has `?hideUnverified`. If `mapId` is null, the panel shows "No control map for <title>".

- [ ] **Step 1: Write failing tests:** `active follows read value not target`; `nothing clickable when sim disconnected`; `write-only shows unknown badge and no active`; `indicator is never clickable`; `failed shows failed badge`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** In dev with `MOCK_DROP=BEACON` env (wire to `dropWritesMatching` in `main.ts`): clicking beacon shows pending, then "Didn't take"; gear shows TRANSIT on the indicator for ~8 s.
- [ ] **Step 6:** Commit `feat: controls panel`.

---

### Task 12: Checklist panel and A380 checklist content

**Files:**
- Create: `src/web/components/ChecklistPanel.tsx`, `config/checklists/a380.yaml`
- Test: `tests/server/config/a380Checklists.test.ts`

- Panel: list titles with complete ticks; active list expanded; each item shows `challenge ..... response`, a checkbox, and a green/amber dot for `auto` match/mismatch. Clicking a title sends `activateChecklist`; "Reset all" asks for confirmation, then sends `resetChecklists`.
- Content: checklists Before Start, After Start, Before Takeoff, After Takeoff, Approach, Landing, After Landing, Parking, Securing, written from generally known Airbus/A380 normal-checklist items. Use autoChecks against the v1 control ids: `beacon`, `flaps`, `spoilers`, `autobrake`, `strobe`, `landing_lights`, `nose_light`, `gear`. A header comment says the file is meant to be edited to match the iniBuilds manual or Darren's SOPs.

- [ ] **Step 1: Write failing test:** `a380 checklists load and every autoCheck control id exists in mock-a380.yaml`.
- [ ] **Step 2:** FAIL. **Step 3:** Write content + panel. **Step 4:** PASS.
- [ ] **Step 5:** In dev, with two browser windows: ticks sync live; beacon item goes green when beacon is ON.
- [ ] **Step 6:** Commit `feat: checklist panel and A380 checklists`.

---

### Task 13: Real SimConnect source with MobiFlight

**Files:**
- Create: `src/server/sim/mobiflight.ts`, `src/server/sim/simconnectSim.ts`
- Test: `tests/server/sim/mobiflight.test.ts` (fake transport; real SimConnect is verified manually)

**Interfaces:**
- Produces:
```ts
export interface ClientDataTransport {   // thin adapter over node-simconnect client-data calls
  createArea(name: string, size: number): Promise<number>;     // map name→id (+ create if ours)
  writeString(areaId: number, s: string): void;                 // fixed 1024-byte, NUL-padded
  onString(areaId: number, cb: (s: string) => void): void;
  defineFloats(areaId: number, count: number): void;            // float32 at offset i*4, CHANGED-only requests
  onFloat(areaId: number, cb: (index: number, value: number) => void): void;
}
export class MobiFlightClient extends EventEmitter<{ value: [rpn: string, value: number]; ready: [] }> {
  constructor(t: ClientDataTransport, clientName = 'RemoteCopilot');
  connect(): Promise<void>;          // registers client, resolves on "MF.Clients.Add.<name>.Finished"
  setWatched(rpns: string[]): void;  // MF.SimVars.Clear then MF.SimVars.Add.<rpn> per rpn, in order; index i ↔ rpns[i]
  execute(rpn: string): void;        // MF.SimVars.Set.<rpn> then MF.DummyCmd
}
export class SimConnectSim extends EventEmitter<SimEvents> implements SimSource { constructor(opts?: { retryMs?: number }) }
```
- Protocol (MobiFlight WASM, **verify names/sizes against the MobiFlight-WASM-Module source before coding**): default areas `MobiFlight.Command` / `MobiFlight.Response` (1024-byte strings); write `MF.Clients.Add.<name>` and await `MF.Clients.Add.<name>.Finished`; then use `<name>.Command`, `<name>.Response`, `<name>.LVars` (float32 per registered var). Always follow a command with `MF.DummyCmd` so a repeated identical command isn't ignored.
- `SimConnectSim`: `open('RemoteCopilot', Protocol.KittyHawk)`; on failure/quit → emit `disconnected`, retry every `retryMs` (5000). Telemetry data definition: `INDICATED ALTITUDE` feet, `HEADING INDICATOR` degrees, `AIRSPEED INDICATED` knots, `VERTICAL SPEED` feet per minute, `GROUND VELOCITY` knots, `PLANE LATITUDE` degrees, `PLANE LONGITUDE` degrees, `GPS GROUND TRUE TRACK` degrees; request on `SIM_FRAME` with interval 5. Aircraft: request `TITLE` (string256) on open and on system event `AircraftLoaded`. `watch`/`execute` go through `MobiFlightClient`. If MobiFlight never answers within 5 s, log "MobiFlight WASM module not responding — is it installed in Community?" and keep controls disconnected (telemetry still works).

- [ ] **Step 1: Write failing tests** for `MobiFlightClient`: `connect writes Clients.Add and resolves on Finished`; `setWatched clears then adds in order`; `float at index 1 emits value for rpns[1]`; `execute sends Set then DummyCmd`; `setWatched during pending connect is applied after ready`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement both. **Step 4:** PASS.
- [ ] **Step 5 (manual, needs Darren with MSFS running):** `npm start`, load any default aircraft: telemetry matches the sim; stop MSFS → banner; restart → reconnects. Record the outcome in the commit message.
- [ ] **Step 6:** Commit `feat: SimConnect + MobiFlight sim source`.

---

### Task 14: Mapping test page

**Files:**
- Create: `src/server/mapping/mappingApi.ts`, `src/web/components/MappingPage.tsx`, `config/aircraft/inibuilds-a380.candidates.yaml` (empty skeleton per control id)
- Modify: `src/server/server.ts` (route `mapWatch`/`mapExec` messages, mount API), `src/web/App.tsx` (hash route `#/mapping`, no nav link)
- Test: `tests/server/mapping/mappingApi.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Candidates { [controlId: string]: { reads: string[]; writes: string[]; notes?: string } }
export interface SaveRequest { mapFile: string; control: Pick<ControlEntry, 'id' | 'read' | 'positions' | 'verified' | 'notes'> }
export interface MappingApi { candidates(): Candidates; save(req: SaveRequest): Result }   // save edits the YAML Document in place, preserving comments; validates via loadControlMaps; reloads maps
export function createMappingApi(dir = 'config/aircraft'): MappingApi;
// HTTP: GET /api/mapping/candidates, POST /api/mapping/save
```
- Server: `mapWatch` → `sim.watch('mapping:<clientId>', rpns)`; forward matching `value` events as `mappingValues` to that client only; clear on disconnect. `mapExec` → `sim.execute(rpn)` (errors returned as `error`).
- Page: choose a control → candidate reads listed with live values; a free-text RPN box to add reads/writes; a "Fire" button per write; a position editor (value, label, raw, set); "Save verified" / "Save unverified" with notes. Prominent warning text: "Writes go straight to the sim."

- [ ] **Step 1: Write failing tests:** `save updates existing control and keeps file comments`; `save adds a new control`; `save rejects invalid entry and leaves file unchanged`; `mapWatch values go only to requesting client` (in `server.test.ts`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: mapping test page`.

---

### Task 15: A380 control map draft, candidates, tunnel, README

**Files:**
- Create: `config/aircraft/inibuilds-a380.yaml`, fill `config/aircraft/inibuilds-a380.candidates.yaml`, `scripts/tunnel.ps1`, `README.md`
- Test: `tests/server/config/a380Map.test.ts`

- Research candidates for each must-have control (gear, flaps, spoilers, autobrake, beacon, strobe, landing_lights, nose_light, turnoff_lights) plus indicators `gear_actual`/`flaps_actual`, and nice-to-haves (seatbelts, no_smoking, xpdr_tcas, apu_master, apu_start, apu_bleed, wing_anti_ice, eng_anti_ice). Sources: MobiFlight HubHop presets for the iniBuilds A380, the MobiFlight A380 profiles and YourControls A380 profile on flightsim.to. If a download isn't possible, list the source URL in `notes` for Darren to fetch. Standard SimVars/K-events (e.g. `(A:GEAR HANDLE POSITION, Bool)`, `(>K:GEAR_UP)`) go in as first candidates where plausible.
- `inibuilds-a380.yaml`: `match: ["A380"]`, every control present with its best candidate, `verified: false`; flaps positions `0/1/2/3/FULL`; control ids identical to `mock-a380.yaml`.
- `tunnel.ps1`: checks `cloudflared` is on PATH (else prints `winget install --id Cloudflare.cloudflared`), runs `cloudflared tunnel --url http://localhost:<port from local.yaml>`, prints the `trycloudflare.com` URL line to paste into Meet chat. README notes the optional named-tunnel upgrade.
- README: prerequisites (Node 22, MobiFlight WASM module for MSFS 2024, cloudflared), setup (`npm install`, copy `local.example.yaml`), `npm start`, `npm run dev` (mock), tunnel, mapping-session how-to, editing checklists/control maps.

- [ ] **Step 1: Write failing test:** `a380 map loads, has all must-have ids, ids match mock-a380`.
- [ ] **Step 2:** FAIL. **Step 3:** Write files. **Step 4:** PASS; `npm test` all green.
- [ ] **Step 5:** Commit `feat: A380 control map draft, tunnel script, README`.

---

### Task 16: In-sim mapping sessions (with Darren)

Not code. A checkpoint run with Darren in the A380, using the mapping page.

- [ ] **Step 1:** Darren starts the session: MSFS 2024 + A380 cold and dark at a gate, `npm start`, opens `http://localhost:8080/#/mapping`.
- [ ] **Step 2:** For each must-have control, in order: confirm a candidate read tracks the cockpit in every position; fire each position's write and confirm the switch moves both ways; save as verified. A control that only half-works is saved read-only or write-only per the spec's partial-controls rule, with notes.
- [ ] **Step 3:** Repeat for nice-to-haves if time allows.
- [ ] **Step 4:** End-to-end check on the main dashboard with the tunnel: a second device via the tunnel URL logs in, operates gear/flaps/lights, and sees changes Darren makes in the cockpit within ~1 s; checklist auto-checks colour correctly.
- [ ] **Step 5:** Commit `chore: verified A380 control mappings` with a list of verified / partial / unmapped controls.
