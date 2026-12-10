# Remote Copilot — Design

**Date:** 2026-12-10
**Status:** Approved 2026-12-10

## Intent

Darren flies MSFS 2024 with a friend who joins remotely over Google Meet (voice + screen share). The friend wants a real co-pilot role instead of watching. Remote Copilot is a browser dashboard served from Darren's PC that gives the friend live flight data, a live route map, the Pilot Monitoring (PM) controls of the aircraft, and the normal checklists.

Roles follow Airbus practice: Darren is **Pilot Flying (PF)** in the sim; the friend is **Pilot Monitoring (PM)** in the browser. Meet stays as the voice channel — callouts and checklist challenge/response happen there.

Primary aircraft: **iniBuilds Airbus A380 Airliner (MSFS 2024)**.

## Goals

1. Friend opens a link from anywhere and, after entering a password, sees the dashboard.
2. Live flight data: indicated altitude, heading, indicated airspeed, vertical speed, ground speed — updated several times per second.
3. Live map: the SimBrief flight plan route plus the aircraft's current position, heading and a short trail.
4. PM controls that act on the A380 in the sim, and that always display the **real cockpit state** (two-way sync).
5. Normal checklists the PM reads and ticks off, shared live between both screens, with auto-check against sim state where possible.
6. Darren runs the same dashboard on a second screen; both views share one live state.

## Non-goals (v1)

- Flight controls, thrust, autopilot/FCU — those are PF's.
- More than one co-pilot / role-based permissions (both connected users have identical capabilities).
- A second sim / shared-cockpit (the friend is assumed not to own MSFS).
- Aircraft other than the iniBuilds A380 (the design allows adding them later via control maps).
- Recording, replay, flight logging.

## Anti-goals (failure even if it "works")

- **A switch that lies.** The UI must never show a state the cockpit isn't in. A click that didn't take effect must be visible as such.
- **Strangers controlling the aircraft.** The tunnel exposes the server publicly; nothing works without the password.
- **Noticeably hurting sim performance.** Data requests must be modest (no per-frame polling of large variable sets).
- **Hard-coded control wiring.** Adding or fixing a switch must not require code changes — the A380's variables are undocumented and will need trial and error.

## Constraints

- Host: Windows 10, MSFS 2024, iniBuilds A380 (v1.0.6 at time of writing).
- Free tools only.
- MobiFlight WASM module (MSFS 2024 build) installed in the Community folder, for reading LVars and executing calculator code (including `B:` input events) that standard SimConnect events don't reach.
- iniBuilds publishes no official list of A380 variables/events. Names come from community sources (MobiFlight A380 profiles, the YourControls A380 profile, Stream Deck profiles) and MSFS Developer Mode inspection, and **each must be verified in the sim**.

## Approaches considered

**Server stack**

| Option | Trade-off | Decision |
|---|---|---|
| A. TypeScript / Node.js with `node-simconnect`; MobiFlight WASM for A380-specific vars | One language end-to-end; community (not official) SimConnect library, mitigated because aircraft-specific work goes through MobiFlight calculator code | **Chosen** |
| B. C# / .NET with official managed SimConnect | Most official sim access, but two languages and heavier setup for a small server | Rejected |
| C. Front end on FSUIPC7 + WebSocket Server | Least code, but paid licence, extra app per session, limited to what FSUIPC exposes | Rejected |
| Python SimConnect | Library unmaintained | Dropped early |

**Remote access**

| Option | Trade-off | Decision |
|---|---|---|
| Cloudflare Tunnel (`cloudflared`) | Free, friend installs nothing; server is publicly reachable so password is essential | **Chosen** |
| Tailscale | Most private, but friend must install and join a tailnet | Rejected |
| ngrok | Free tier interstitial warning page and limits | Rejected |

Smaller calls (Claude's): Leaflet + OpenStreetMap tiles for the map; WebSockets for live updates.

## Architecture

```
MSFS 2024 + iniBuilds A380 + MobiFlight WASM
        │  SimConnect (SimVars, key events, MobiFlight client-data channel)
        ▼
Node.js server (Darren's PC)
  ├─ Sim link: connects/reconnects to SimConnect, subscribes to telemetry + control state
  ├─ Control engine: loads control map, reads state, executes commands, confirms them
  ├─ Checklist engine: loads checklist file, holds shared tick state, evaluates auto-checks
  ├─ SimBrief fetcher: pulls latest OFP by username
  ├─ Auth: password login → session cookie; WebSocket requires valid session
  └─ HTTP (static UI) + WebSocket hub (broadcast state, receive commands)
        │  localhost:PORT
        ▼
cloudflared tunnel → https URL → friend's browser
Darren's second screen → http://localhost:PORT (still behind the same login)
```

All shared state (control states, pending commands, checklist ticks, loaded route) lives on the server. Clients are views: they render what the server broadcasts and send commands. A newly connected client receives a full snapshot, then deltas.

## Components

### Sim link
- Connects to SimConnect on start; if MSFS isn't running or disconnects, retries every few seconds and broadcasts `sim: disconnected`, which the UI shows as a banner and greys out controls.
- Subscribes to telemetry SimVars at a modest rate (target ~4 Hz): `INDICATED ALTITUDE`, `HEADING INDICATOR` (magnetic), `AIRSPEED INDICATED`, `VERTICAL SPEED`, `GROUND VELOCITY`, `PLANE LATITUDE`, `PLANE LONGITUDE`, `GPS GROUND TRUE TRACK` (or true heading).
- Connects to the MobiFlight WASM module's client-data channel to read LVars and execute calculator code.
- Detects the loaded aircraft (`TITLE` / `ATC MODEL`) and selects the matching control map; if none matches, controls are disabled with a message ("No control map for <aircraft>").

### Control map (data file, per aircraft)
A JSON or YAML file (e.g. `config/aircraft/inibuilds-a380.yaml`). Each control entry declares:
- `id`, `label`, `group` (e.g. Gear & Flaps, Exterior Lights, Brakes & Spoilers, Cabin Signs, APU, Anti-ice)
- `type`: `toggle` (on/off), `multi` (discrete positions, e.g. strobe OFF/AUTO/ON, autobrake DISARM/LO/2/3/HI/RTO), `lever` (flaps 0/1/2/3/FULL)
- `positions`: list of `{ value, label }`
- `read`: how to get current state — a SimVar, an LVar via MobiFlight, or calculator code — plus a mapping from raw values to position values
- `write`: how to set a position — a standard SimConnect key event, an input event / `B:` var via calculator code, or LVar write — per position or as a parameterised template
- `verified`: boolean + notes; unverified controls are shown with a subtle "unverified" marker in the UI during development and can be hidden by a flag

The control engine must support all three read/write mechanisms so switching a control from one method to another is a file edit.

**Partial controls (decided by Darren):** `read` and `write` are each optional. If a control can't be both read and written reliably, ship what works, clearly labelled — never pretend:
- **Write-only** → rendered as plain action buttons per position, with a visible "state unknown — check cockpit" label; no confirmation step (there is nothing to confirm against); never shows an on/off state.
- **Read-only** → rendered as a status indicator only, no interaction.
- A must-have control that ends up partial or unmappable does **not** block the release; it is noted in the control map and revisited later.

### Control set (v1)
**Must-have:** landing gear (UP/DOWN), flaps lever (0/1/2/3/FULL), ground spoilers (ARM/DISARM), autobrake (A380 positions), beacon, strobe (OFF/AUTO/ON), landing lights, taxi/nose light (OFF/TAXI/T.O.), runway turnoff lights.
**Nice-to-have (same release if mapping goes smoothly, else next):** seatbelt and no-smoking signs, transponder/TCAS mode, APU master and start, APU bleed, wing/engine anti-ice.

Exact A380 positions for each multi-position control are taken from the aircraft during mapping.

### Command confirmation
1. Client sends `{ controlId, targetValue }`.
2. Server executes the write and marks the control `pending` (broadcast).
3. When the read value equals the target, the control becomes `confirmed`.
4. If not matched within ~1 s (configurable per control — gear and flaps physically take longer, but their *lever* state should change fast, so confirm on lever/handle state, not on gear/flap position), the control shows a **warning** state ("didn't take — check cockpit") and reverts to displaying the actual value.
5. Changes made by Darren in the cockpit are picked up by the normal state subscription and broadcast; no command involved.

Gear and flaps also show *actual* position/transit (e.g. gear in transit, flaps moving) separately from lever position, sourced from standard SimVars or A380 LVars.

### Checklists
- Content in an editable file (e.g. `config/checklists/a380.yaml`): ordered checklists (Before Start, After Start, Before Takeoff, After Takeoff, Approach, Landing, After Landing, Parking, Securing), each with items `{ challenge, response, autoCheck? }`.
- `autoCheck` references a control id (or telemetry value) and an expected value/set, e.g. `{ control: beacon, equals: ON }`.
- Initial content is authored from generally known A380 normal-checklist items; Darren can edit to match the iniBuilds documentation or his own SOPs.
- UI: one checklist active at a time with the others listed; PM ticks each item; items with autoCheck show green when the sim matches, amber when it doesn't (ticking is never automatic and never blocked). Completing a checklist marks it complete and opens the next.
- Tick state is shared and live across all connected clients. "Reset all" clears for the next flight. State is held in server memory (lost on server restart — acceptable).

### SimBrief route
- SimBrief username set in config.
- Fetch latest OFP: `https://www.simbrief.com/api/xml.fetcher.php?username=<name>&json=1`.
- Extract origin, destination, (alternate optional), and the navlog fixes (ident, lat, lon) to draw the route polyline with labelled waypoints.
- Fetched on server start and on a "Reload route" button; the result is shared to all clients.
- Failures (no plan, network) show a non-blocking message on the map.

### Map
- Leaflet with OpenStreetMap tiles.
- Route polyline + waypoint markers/labels, origin/destination markers.
- Aircraft icon rotated to track/heading, a short trail (last N minutes), auto-follow toggle (on by default; panning by hand turns it off).

### Telemetry panel
Big readable values: ALT (ft), HDG (°), IAS (kt), V/S (ft/min), GS (kt). Sim connection status indicator.

### Auth
- Single session password in config (not committed if a repo is used; e.g. `.env` or `config/local.yaml`).
- Login page → signed, HTTP-only session cookie. All HTTP routes except login and the WebSocket upgrade require it.
- Basic brute-force protection (rate-limit login attempts).
- Applies equally on localhost (simplest and safe).

### Tunnel
- `cloudflared` started separately (documented command / helper script). Default: Cloudflare **quick tunnel** (no account; URL changes each run, Darren pastes it into Meet chat). A named tunnel with a fixed hostname is an optional upgrade if Darren has a domain on Cloudflare.
- WebSockets work through Cloudflare Tunnel without extra config.

### Mock sim mode
A `--mock` mode in which the sim link is replaced by a simulator that produces plausible telemetry along the loaded SimBrief route and honours control commands (with optional injected failures/delays). Used to build and test the UI and command-confirmation logic without MSFS running.

## Dashboard layout (indicative)

```
┌───────────────────────────────────────────────────────────────┐
│ REMOTE COPILOT   EGLL → OMDB   ● SIM CONNECTED   2 connected  │
├──────────────┬────────────────────────────────┬───────────────┤
│ ALT  34,000  │                                │ CHECKLISTS    │
│ HDG  112°    │            MAP                 │ ▸ Before Start│
│ IAS  287 kt  │   route + live aircraft        │   Beacon...ON ●│
│ V/S  +0      │                                │   ...         │
│ GS   498 kt  │                                │ [Reset all]   │
├──────────────┴────────────────────────────────┴───────────────┤
│ CONTROLS: Gear [UP|DOWN]  Flaps [0 1 2 3 F]  Spoilers [ARM]   │
│ Autobrake [..]  Beacon ◯  Strobe [OFF AUTO ON]  Land ◯ ...    │
└───────────────────────────────────────────────────────────────┘
```
Exact visual design is left to the builder; desktop-first, should remain usable on a tablet.

## A380 mapping workflow (part of the build)
**Who:** Darren performs in-sim verification — he is the only one with MSFS and the A380. The UI and server are built and tested against `--mock` mode first; the plan includes a few short, scheduled in-cockpit mapping sessions with Darren.

**Mapping test page** (Claude's call, to keep those sessions quick): a dev-only page in the dashboard (behind the same login, hidden from normal navigation) where Darren can:
- pick a control (or create a new one),
- see a list of candidate read sources / write commands (SimVar, LVar, calculator code incl. `B:` events) prepared in advance from community sources,
- watch candidate read values live, fire candidate writes with one click and observe the cockpit,
- save the working read/write pair (and positions/value mapping) to the control map with `verified: true` and notes.

Steps:
1. Install MobiFlight WASM module (MSFS 2024).
2. For each control, gather candidate variable/event names from community A380 sources (MobiFlight A380 profiles, YourControls A380 profile, Developer Mode inspection) and load them as candidates.
3. In a mapping session, verify on the test page: read value matches cockpit, write moves the switch both ways, all positions reachable.
4. Save to the control map. Anything that only half-works follows the partial-controls rule above.

## What's left to the builder
- Front-end framework and styling choice (lightweight preferred).
- File format choice for config (JSON vs YAML) and exact schema.
- Precise telemetry rate and trail length.
- Project layout, test framework, packaging (e.g. a single `npm start` plus a tunnel script).
