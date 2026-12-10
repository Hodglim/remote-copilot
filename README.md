# Remote Copilot

A password-protected web dashboard, served from your PC, that lets a friend fly with you as
**Pilot Monitoring** in the iniBuilds A380 (MSFS 2024). They open a link in their browser and get:

- live flight data (altitude, speed, heading, etc.),
- your SimBrief route on a live map with the aircraft's position,
- the PM controls (gear, flaps, speedbrake, autobrake, exterior lights, and more) - two-way: what they
  press moves the switch in your cockpit, and what you move in the cockpit shows up on their screen,
- the normal checklists, shared between you.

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
3. **cloudflared** (Cloudflare's free tunnel, gives your friend a public https link). In a terminal:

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
   Share this URL in Meet chat: https://something-random.trycloudflare.com
   ```

5. Paste that URL into the Meet chat. Tell your friend the password (say it, or send it separately).
   The URL is different every time you run the tunnel.
6. You can open the dashboard yourself at http://localhost:8080 (same password).

To finish: press **Ctrl+C** in both terminals. Closing the tunnel immediately cuts off the public link.

### Optional: a fixed link (named tunnel)

The quick tunnel above needs no account but gives a new URL each time. If you own a domain that is on
Cloudflare, you can set up a *named tunnel* once and get a permanent address like
`https://copilot.yourdomain.com`:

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
and `npm run tunnel` are both still running. If you restarted the tunnel, the URL changed - send the new
one.

**`npm run tunnel` says cloudflared is not installed**
Run `winget install --id Cloudflare.cloudflared`, close and reopen the terminal, try again.

**Login keeps failing**
The password is whatever is in `config\local.yaml` (restart `npm start` after changing it).

## For developers

```
npm test          # unit tests (Vitest)
npx tsc --noEmit  # type check
npm run build     # build the web app into dist/web
```

Design: `docs/superpowers/specs/2026-12-10-remote-copilot-design.md`.
