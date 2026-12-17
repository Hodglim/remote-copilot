# Remote Copilot

A password-protected web dashboard, served from your PC, that lets a friend fly with you as
**Pilot Monitoring** in the iniBuilds A380 (MSFS 2024). They open a link in their browser and get:

- live flight data (altitude, speed, heading, etc.),
- your SimBrief route on a live map with the aircraft's position,
- the PM controls (gear, flaps, speedbrake, autobrake, exterior lights, and more) - two-way: what they
  press moves the switch in your cockpit, and what you move in the cockpit shows up on their screen,
- the normal checklists, shared between you,
- **Pilot Monitoring aids** (section 8): callout prompts ("100 knots", "V1", "Positive climb", stable-approach
  gates, "Minimum"...) with a soft chime, flap speed limits, fuel against the SimBrief plan, an FCU mirror, a
  shared briefing card, a COM1/transponder panel and cabin announcements,
- **charts and taxi help**: links to free ChartFox charts for your airports, and an airport diagram on the
  map (runways, named taxiways, stands) under the moving aircraft.

You keep talking over Google Meet as usual. Your friend installs nothing.

---

## 1. What you need (one-time installs)

1. **Node.js 22 or newer** (24 LTS recommended) - https://nodejs.org. Check with `node -v` in a terminal.
2. **MobiFlight WASM module for MSFS 2024** - this is what lets the dashboard read and move A380 switches.
   - Easiest: install **MobiFlight Connector** (https://www.mobiflight.com, free). On first start it offers
     to install the WASM module into your MSFS 2024 Community folder - say yes (or use
     *Extras > Install WASM Module*). You do **not** need to keep the Connector running afterwards.
   - Or install only the module: download `mobiflight-event-module` from
     https://github.com/MobiFlight/MobiFlight-WASM-Module/releases and unzip it into your MSFS 2024
     Community folder.
   - Restart MSFS after installing.
3. **Tailscale** (free; gives your friend a public https link that stays the same every session).
   - Install it from https://tailscale.com/download and sign in (a Google or Microsoft account is fine).
   - The first time you run `npm run tunnel`, Tailscale prints a link asking you to enable **Funnel**
     (and HTTPS) for your account. Open it, approve, and the tunnel carries on. You only do this once.
   - Your friend does **not** need Tailscale - they just open the link.
4. *Optional fallback:* **cloudflared** (Cloudflare's free quick tunnel, no account, but a new random
   link every run). Only needed if you want a backup to Tailscale:

   ```
   winget install --id Cloudflare.cloudflared
   ```

   Close and reopen the terminal afterwards so it's on the PATH.

## 2. First-time setup

In a terminal in this folder:

```
npm install
copy config\local.example.yaml config\local.yaml
```

Then open `config\local.yaml` in a text editor and fill it in:

| Setting            | What to put                                                                 |
|--------------------|-----------------------------------------------------------------------------|
| `password`         | The password your friend types to log in. Pick a real one - the link is public. At least 8 characters; the server refuses to start with the example `change-me`. |
| `sessionSecret`    | Any long random string (mash the keyboard, 40+ characters). Changing it logs everyone out. |
| `simbriefUsername` | Your SimBrief username (the one in your SimBrief account settings).       |
| `port`             | Leave at `8080` unless something else uses that port.                      |

`config\local.yaml` holds your secrets and is never committed to git.

## 3. Each flying session

1. Start MSFS 2024 and load the A380 (any order - the server waits for the sim and reconnects by itself).
2. Generate your flight plan in SimBrief as usual.
3. Terminal 1:

   ```
   npm start
   ```

   Wait for `Remote Copilot on http://localhost:8080`. You'll also see `Connected to MSFS via SimConnect`
   and `MobiFlight WASM module connected` once the sim is up.
4. Terminal 2:

   ```
   npm run tunnel
   ```

   After a few seconds it prints a green line:

   ```
   Share this URL in Meet chat: https://your-pc.tailxxxxxx.ts.net
   ```

5. Paste that URL into the Meet chat. Tell your friend the password (say it, or send it separately).
   With Tailscale the URL is the same every session, so your friend can bookmark it - but it only works
   while `npm run tunnel` is running.
6. You can open the dashboard yourself at http://localhost:8080 (same password).

To finish: press **Ctrl+C** in both terminals. Closing the tunnel immediately cuts off the public link.

Because the address never changes, anyone who learns it can reach the login page while the tunnel is up:
keep a strong password.

### Backup: Cloudflare quick tunnel

If Tailscale isn't working, run this instead of `npm run tunnel` (needs cloudflared, see section 1):

```
npm run tunnel:cloudflare
```

It prints a random `https://something-random.trycloudflare.com` link that changes every run. (If Tailscale
isn't installed at all, `npm run tunnel` uses Cloudflare by itself.) Quick tunnels have no uptime
guarantee: if the link gives "server not found" even after 30 seconds, Cloudflare's quick-tunnel service
is having problems - use Tailscale.

### Optional: a fixed Cloudflare link (named tunnel)

If you own a domain that is on Cloudflare, you can instead set up a *named tunnel* once and get a
permanent address like `https://copilot.yourdomain.com`:

```
cloudflared tunnel login
cloudflared tunnel create remote-copilot
cloudflared tunnel route dns remote-copilot copilot.yourdomain.com
cloudflared tunnel run --url http://127.0.0.1:8080 remote-copilot
```

Use the last command instead of `npm run tunnel` from then on. Keep a strong password - the address
never changes, so anyone who learns it can reach the login page.

## 4. Practising without the sim (mock mode)

```
npm run dev
```

This runs a fake A380 ("Mock A380") that flies your SimBrief route, with controls that respond like the
real ones. Open http://localhost:5173 (log in with your password). It needs `config\local.yaml` with
`port: 8080`. Good for showing your friend around before a real flight. Mock mode never touches MSFS.

The mock flies a whole flight: it waits on the runway at your origin (gear down, flaps 2), rolls, takes off,
climbs to the planned cruise level, does a 3-degree descent and lands at your destination, then starts again.
So every callout and reminder fires at the right moment. Options (PowerShell - set them, then `npm run dev`):

```
$env:MOCK_RATE = "10"                                # run the flight 10x faster
$env:SIMBRIEF_FILE = "tests\fixtures\simbrief-ofp-full.json"   # use a saved flight plan instead of SimBrief
$env:MOCK_PROFILE = "cruise"                         # the old behaviour: level at FL350, looping the route
```

Remove them again with `Remove-Item Env:MOCK_RATE` (etc.) or close the terminal. To try the master warning
/ caution lights in mock mode, open the mapping page and run `1 (>L:MOCK_MASTER_WARNING)` with **Try an RPN**
(`0` to switch it off).

## 5. Mapping the A380 controls (do this before relying on the controls)

The file `config\aircraft\inibuilds-a380.yaml` says, for each control, which sim variable to read and
what to send to move it. The current version is a **first draft** built from community sources
(MobiFlight HubHop presets etc.) and **none of it has been tested in the cockpit yet** - every control
shows a small *unverified* tag in the dashboard until you check it.

Checking is done on a hidden page. With MSFS running, the A380 loaded on the ground, and `npm start`
running:

1. Open http://localhost:8080/#/mapping (log in first). The top line should say *Sim: connected*,
   the aircraft title, and *live*. The red warning is real: **buttons on this page move switches in the
   sim immediately.**
2. Pick a control from the list, e.g. `beacon`.
3. **Reads:** each candidate read shows its live value. Flip the switch in the cockpit and watch which
   read changes in step with it. Click **Use as read** on the one that follows the switch.
4. **Writes:** click **Fire** on a candidate and watch the cockpit. Find a write that moves the switch to
   each position. (The notes in `inibuilds-a380.candidates.yaml` say which write is meant for which
   position.) Use **Try an RPN** to test your own ideas, e.g. something you found in a MobiFlight profile.
5. **Positions:** one row per switch position. For each: put the switch in that position (in the cockpit
   or with a write), click **Use current raw** to record the number the read shows, and put the working
   write into *set*. Keep the existing position *value* names (e.g. `OFF` / `AUTO` / `ON`) - the checklists
   refer to them.
6. **Save verified** once the read follows the cockpit and every position works both ways. Use
   **Save unverified** to save progress you're not sure about yet. Add a short note (e.g.
   "works, gear lever takes ~1 s"). The dashboard picks up the change straight away.
7. Repeat for each control. Start with the must-haves: gear, flaps, spoilers, autobrake, beacon, strobe,
   landing lights, nose light, runway turnoff lights.

Tips:
- The **gear** and **flaps** controls follow the *lever*; *gear_actual* and *flaps_actual* show where the
  wheels/flaps really are (they're read-only indicators).
- The draft's guesses are weakest for autobrake, spoilers and the TCAS/anti-ice controls - expect to
  spend more time there.
- If a candidate read shows nothing at all, that variable probably doesn't exist on this aircraft.

### Partial controls

If you can only get half of a control working, save what works - the dashboard is honest about it:

- **Read only** (you found the variable but no write moves the switch): shown as a status display your
  friend can't press.
- **Write only** (a write works but nothing reads the switch back): shown as plain buttons with
  *"State unknown - check cockpit"*. Your friend can press them, but the dashboard can't confirm it worked.

A control with neither a read nor a write can't be saved - leave it out of the file instead.

When your friend presses a normal (two-way) control, it shows a pending state until the sim confirms. If
the switch hasn't moved within about a second, it shows *"Didn't take - check cockpit"* and goes back to
showing the real position.

## 6. Editing checklists and control maps by hand

Both are plain text (YAML) files you can edit in any text editor (Notepad works; VS Code is nicer).
Restart `npm start` after editing them by hand.

- **Checklists:** `config\checklists\a380.yaml`. Each checklist has a title and items with a `challenge`
  and `response`. An optional `autoCheck` colours the item green/amber when a control matches, e.g.
  `autoCheck: { control: beacon, equals: "ON" }` - the control id and value must exist in the control
  map. Ticking is always done by hand; auto-check only colours.
- **Control maps:** `config\aircraft\*.yaml`. `inibuilds-a380.yaml` is the real aircraft,
  `mock-a380.yaml` is for mock mode. The `match` line decides which map is used: the aircraft title MSFS
  reports must contain one of those words. Each control has a `read`, and `positions` with a `value`,
  `raw` number and `set` command. The mapping page (section 5) writes these for you, so hand-editing is
  mostly for labels and groups.
- **Candidates:** `config\aircraft\inibuilds-a380.candidates.yaml` is just the list of ideas shown on the
  mapping page. Add your own reads/writes there if you find good ones.

- **PM extras in the control map** (optional, all three): `limits.vfe` (flap limit speeds per flaps
  position, for the flap tile), `readouts` (read-only values: the FCU strip and master warning/caution) and
  `radio` (COM1 + transponder reads and the commands that set them). See the end of
  `inibuilds-a380.yaml` - all checked in the cockpit except master warning/caution, which are still to be found.

Indentation matters in YAML (use spaces, not tabs). If you break a file, `npm start` stops with a
message naming the file and the problem.

## 7. Troubleshooting

**"SIM DISCONNECTED" in the dashboard header**
The server can't reach MSFS. Check MSFS is running and you're in the aircraft (not just the main menu).
The server retries every 5 seconds; the terminal shows `Waiting for MSFS ...` while it waits.

**Controls all show unknown / "MobiFlight WASM module not responding" in the terminal**
The MobiFlight module isn't installed or MSFS was started before it was installed. Check that the
MobiFlight module folder is in your MSFS 2024 Community folder, then restart MSFS.

**No controls at all, only telemetry**
The aircraft title didn't match a control map. The mapping page shows the title MSFS reports; add a word
from it to `match:` in `config\aircraft\inibuilds-a380.yaml` and restart.

**A control says "Didn't take - check cockpit"**
The command was sent but the switch didn't move (or the read doesn't follow it). Re-check that control on
the mapping page.

**SimBrief errors on the map**
- "SimBrief username not set" - fill in `simbriefUsername` in `config\local.yaml` and restart.
- "Could not reach SimBrief" - internet problem; try **Reload route** later.
- Any other SimBrief message - usually no flight plan generated yet, or a wrong username. Generate the
  plan on simbrief.com, then press **Reload route**.

**"LINK LOST" in the header**
The browser lost its connection to your PC. It reconnects by itself. If it doesn't: check `npm start`
and `npm run tunnel` are both still running. (With the Cloudflare backup, restarting the tunnel changes
the URL - send the new one.)

**`npm run tunnel` says Tailscale is not connected**
Open Tailscale from the Start menu or tray icon, sign in / click Connect, and run it again.

**`npm run tunnel` prints a Tailscale link about enabling Funnel**
Open the link, approve Funnel (and HTTPS certificates) for your account; the tunnel continues by itself.
The very first time, the address can take a minute or two to start working.

**`npm run tunnel` says no tunnel program found / cloudflared is not installed**
Install Tailscale (section 1), or for the Cloudflare backup run
`winget install --id Cloudflare.cloudflared`; close and reopen the terminal, try again.

**Login keeps failing**
The password is whatever is in `config\local.yaml` (restart `npm start` after changing it).

**No cabin announcements heard**
They only play on a dashboard with *Play cabin announcements* ticked (Comms tab, *Sound on this device*) - it's on by default
when opened at http://localhost:8080. Browsers block sound until you've clicked the page once, so click
anywhere after opening it. The voice is your browser's built-in speech (Edge/Chrome on Windows sound best).

**FCU strip shows `---`**
That's normal: like the cockpit FCU, SPD and HDG show dashes when managed, and V/S shows dashes until you
pull it. If a value shows 0 or `—` while the cockpit shows a number, its variable is wrong - see section 8,
*Finding a variable*.

**No airport diagram on the map**
The first fetch for a big airport can take 30 seconds or more, and OpenStreetMap's free Overpass service is
sometimes busy - reload the page a minute later. Some small airfields simply have no taxiway data in
OpenStreetMap.

## 8. Pilot Monitoring aids

Everything here is shared: both screens show the same prompts and values, and either of you can edit
the briefing or make a cabin announcement.

**Callout bar** (the wide strip under the header). Shows what the PM should say or do right now, big and
coloured for 8 seconds, then dimmed. **Earlier** lists the last dozen. It covers:

- Takeoff: *100 knots*, *V1*, *Rotate* (V1/VR from the briefing), *Positive climb* - with *Gear UP on PF command*
  if the gear is still down - and *Stop - rejected takeoff* if you abort after 100 kt.
- Climb: *F speed* / *S speed* flap reminders (if F and S are in the briefing; only on the climb after take-off
  or a go-around, never while configuring for landing), *Transition altitude - Baro STD*,
  *Passing 10,000 - Landing lights OFF* (only if they're on), and *1000 to go* towards the FCU altitude
  (needs the `fcu_alt` readout working).
- Descent: *Transition level - Baro QNH*, *Passing 10,000 - Landing lights ON* (only if they're off).
- Approach: stable-approach gates at **1000 ft and 500 ft above ground** - *stable* (green) or *not stable* with
  the reasons: gear not down, flaps not 3/FULL, sink rate over 1,100 fpm, speed outside VAPP -5/+10, speedbrake out.
  *100 above* and *Minimum* from the minimums in the briefing. A go-around is spotted and re-arms everything.
- Landing: *Spoilers* (then reverse green, decel), *70 knots*, and an after-landing reminder listing what's
  still to do (ground spoilers disarm, flaps up, strobe).
- Cabin announcements also show here.

**Monitor strip** (under the callout bar):

- **Flaps** - the limit speed (VFE) for the current flap setting and how far below it you are (amber within
  10 kt, red if over); when clean, the limit for the next step. Values come from `limits.vfe` in the control
  map (approximate A380 figures - check them).
- **Fuel vs plan** - fuel on board against what SimBrief planned for this point of the route, and **EFOB**:
  the fuel you'll land with if today's difference holds, against reserve + alternate. Amber when more than
  1.5% of take-off fuel below plan, red when EFOB drops under reserve + alternate. Needs SimBrief's fuel plan
  and a reasonable match to the route (more than 60 nm off the route shows nothing).
- **FCU** - selected speed, heading, altitude and V/S, plus AP (lit if AP1 or AP2 is engaged) and A/THR,
  following the cockpit through disconnects. Like the real FCU, SPD/HDG show `---` when managed and V/S
  shows `-----` until pulled. A small amber **?** means a readout isn't verified yet. (The control-map YAML also supports
  a managed dot `•` per window - `dot:` in the YAML - but the A380 file doesn't use it.)
- **Master warning / caution** - lit and flashing like the real thing, once their L-vars are mapped.

**Briefing tab.** V1/VR/V2, F/S/green dot, VAPP, baro minimums and transition altitude/level. V-speeds
come from SimBrief's takeoff performance when it made some for your runway; transition values from the
plan. A field you've typed in is never overwritten by **Reload route** (top right of the map), which fetches
your latest SimBrief plan. F, S and green dot aren't in SimBrief - type them from the FMS take-off
performance page. Below: flight number, runways,
weights, fuel figures and the METAR/TAF from planning time.

**Comms tab.**

- **Radio** - COM1 active/standby with a swap button, set a standby frequency (e.g. `121.8` or `121.805`),
  and the squawk. This is normally the PM's job.
- **Cabin** - announcements (*Arm doors*, *Seats for take-off*, *Prepare for landing*...) play a chime and a
  read-out voice **on the PC running the sim** (any dashboard with *Play cabin announcements* ticked),
  so your friend can make the PA and you hear it in the cockpit.
- **Sound on this device** - *Chime when a callout appears* plays a soft tone (two lower tones for a warning
  such as *not stable*) so the co-pilot notices a new prompt. On by default everywhere except the sim PC.
  *Play cabin announcements* is the cabin-audio switch described above.

**Charts** (Briefing tab). *DEP*, *ARR* and *ALTN* buttons open that airport's charts on
[ChartFox](https://chartfox.org) in a new tab: free official charts (airport, SID, STAR, approach) for flight
simulation. Each of you signs in with your own free ChartFox account. Navigraph charts can't be shared - they're
licensed to the subscriber.

**Airport diagram** (map). Zoom in on the departure or destination airport (or press **DEP** / **ARR** on the
map) to see runways, taxiways and stands from OpenStreetMap: outlines from zoom 13, taxiway names (yellow on
black, like the signs) and runway ends from zoom 15, stand numbers from zoom 16, with the aircraft moving
over it while you taxi. The first time an airport is used, the server fetches it from OpenStreetMap's
Overpass service - a big airport can take 30 seconds or more, and the free service is sometimes busy - then
keeps a copy in `cache\airports` so it's instant afterwards. Small airfields may have little or no taxiway data.

**Checklist prompts.** The callout bar says when each normal checklist is due, and both dashboards jump to
it in the Checklists tab. A list that's already fully ticked is never prompted, and finishing any list shows
*<list> checklist complete*.

| Checklist | Prompted when |
|---|---|
| After Start / Before Takeoff | you start taxiing (After Start only if it isn't done yet) |
| After Takeoff / Climb | gear up and flaps 0 (or above 3,000 ft climbing, if gear/flaps can't be read) |
| Approach | descending through the transition level (10,000 ft if none is set in the briefing) |
| Landing | gear down and flaps 3 or FULL on the approach |
| After Landing | 15 seconds after slowing below 30 kt on the ground |
| Parking | stopped with the beacon off (or stopped for a minute if the beacon can't be read) |

**Debrief tab.** Each flight is recorded from the first taxi to engines off at the gate (beacon off while
stopped), and the tab fills in as you go. When the flight ends, *Flight complete - debrief ready* shows and
both dashboards switch to the tab. It shows:

- block and air times, max altitude and distance flown,
- the touchdown: sink rate with a rating (Smooth up to 120 fpm, Normal to 240, Firm to 360, Hard above),
  G-force, speed and any bounces,
- the 1000/500 ft gate results with reasons, go-arounds and a rejected takeoff,
- flap limit overspeeds, how many callouts were prompted, fuel at landing against the plan and fuel burned,
- which checklists were completed.

The last debrief stays until you next taxi. It isn't saved anywhere yet: take a screenshot if you want to
keep it. If the sim disconnects mid-flight, the half-finished debrief is dropped.

### Finding a variable (iniBuilds A380)

Everything in the PM section of `config\aircraft\inibuilds-a380.yaml` has been checked in the cockpit except
master warning/caution (still commented out). When a value doesn't follow the cockpit, or you want to map
something new:

1. **Find candidates** in the sim: turn on Developer Mode, open **Tools > Behaviors**, hover over the
   switch or light and press **Ctrl+G**, then use the **Variables** tab (filter by name, e.g. `ATHR`) and
   watch which value changes as you operate it. iniBuilds variables start `INI_`.
2. **Check it from the dashboard**: open the mapping page (section 5), pick any control, paste the read
   (e.g. `(L:INI_AP1_ON)`) into **Try an RPN** and click **Add as read** to see its live value. (Don't save
   that control - you're only borrowing the page.)
3. **Pick the variable that follows the light or display, not the button.** Input events such as
   `B:AIRLINER_FCU_AP_1` track the push-button, so they go out of step when the autopilot is disconnected
   another way (sidestick or thrust-lever button). Always test a disconnect.
4. Put it in the YAML, set `verified: true`, and restart `npm start`.

## For developers

```
npm test          # unit tests (Vitest)
npx tsc --noEmit  # type check
npm run build     # build the web app into dist/web
```

Design: `docs/superpowers/specs/2026-12-10-remote-copilot-design.md`.
