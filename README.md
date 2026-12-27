# Smart Helmet Control Center

A static control-room dashboard for the ESP32-based **Smart Helmet for Miner Safety** project.
Pure HTML + CSS + vanilla JavaScript — no build step, no dependencies, no backend.

## Run it locally

```bash
python3 serve.py            # → http://localhost:8080/
python3 serve.py 5500       # pick another port
python3 serve.py 8080 0.0.0.0   # also reachable from a phone on the same Wi-Fi
```

Then open <http://localhost:8080/> in a browser. Stop the server with `Ctrl+C`.

Any other static server works the same way, e.g. `npx serve .` or `php -S localhost:8080`.
`serve.py` is just a zero-dependency convenience that disables caching, so a refresh always
shows your latest edits.

> Prefer `http://localhost:8080/` over opening `index.html` via `file://`: the dashboard talks to
> the ESP32 at `http://192.168.4.1/telemetry` and `ws://192.168.4.1:81/`. Browsers block plain
> HTTP/WS calls made from an HTTPS page (mixed content), so serve from plain `http://localhost`.

## Take a copy / save the project

The whole dashboard is just 4 files (`index.html`, `css/app.css`, `js/app.js` + optional `docs/`).
Keep the folder structure — `index.html` loads `css/app.css` and `js/app.js` by relative path.

**Option A — one single HTML file (easiest to carry around)**

```bash
python3 bundle.py                        # → smart_helmet_control_center.html
python3 bundle.py my_helmet_demo.html    # custom file name
```

`bundle.py` inlines the CSS and JS into the HTML, so the result is one self-contained file
you can e-mail, put on a USB stick or open with a double-click. Works offline (the Google
Fonts link simply falls back to system fonts when there is no internet).

**Option B — copy the folder**

Zip/download the project folder from the editor's file panel (or the Git repo) and unpack it
somewhere. Then run `python3 serve.py` inside it, or deploy it to any static host
(GitHub Pages, Netlify Drop, Cloudflare Pages...).

**Option C — open without a server**

Double-clicking `index.html` works for the Simulator mode. Only live ESP32 transports
(HTTP polling / WebSocket) are happier when the page is served from `http://localhost`
(see above).

## Upload to GitHub

**A. Website upload (no Git knowledge needed)**

1. Sign in at <https://github.com> → **New repository**.
2. Name it e.g. `smart-helmet-control-center`, choose **Public**, and create it
   (do **not** tick "Add a README" — you already have one).
3. On the empty repo page click **uploading an existing file**.
4. Drag the whole project folder contents (`index.html`, `css/`, `js/`, `docs/`,
   `serve.py`, `bundle.py`, `README.md`) into the drop zone and click **Commit changes**.
   Drag the `css` and `js` folders themselves so the folder structure is kept.
5. Enable the live site: **Settings → Pages → Source: Deploy from a branch →
   Branch: main / (root) → Save**. After ~1 minute the dashboard is at
   `https://<your-username>.github.io/<repo-name>/`.

**B. Command line (Git)**

```bash
cd path/to/project
git init
git add .
git commit -m "Smart Helmet Control Center"
git branch -M main
git remote add origin https://github.com/<your-username>/<repo-name>.git
git push -u origin main
```

If Git asks for a password, use a **Personal Access Token** (GitHub → Settings →
Developer settings → Personal access tokens → Fine-grained token, scope: this repo,
contents: read/write) or sign in with **GitHub CLI** (`gh auth login`).

**Notes**

- GitHub Pages serves over **HTTPS**, so the Simulator works there, but the browser will
  block plain calls to an ESP32 at `http://192.168.x.x`. For real hardware keep opening the
  dashboard from `python3 serve.py` (`http://localhost:8080`) — GitHub is for sharing/backup.
- Add a `.gitignore` if you ever put Wi-Fi passwords in the sketch: keep the real
  credentials out of `docs/smart_helmet_esp32.ino` before pushing to a public repo.

## Target scope — one helmet or all helmets

Every outgoing action can be aimed at **one helmet** or **broadcast to every helmet**:

- **Send a message to the helmet** card → *Send to*: `HELMET-01 only` / `All 3 helmets`
- **ESP32 command panel** → *Apply to*: `HELMET-01 only` / `All 3 helmets`

With **All helmets** selected, these actions reach every helmet in one click and are logged as a
broadcast:

| Action | Effect on each helmet |
| --- | --- |
| LCD message (typed or quick message) | same 2-line message shown for 15 s, one `lcd_message` frame per helmet |
| Acknowledge & silence | silences every helmet that currently has an unacknowledged alarm |
| Reset SOS incident | clears SOS on every helmet with a latched SOS |
| Telemetry refresh interval | sends `set_interval` to each helmet |
| Demo scenario | applies the scenario to all helmets at once |

The chip in the command panel header shows the current target (`HELMET-01` or `ALL HELMETS`).
The selection lives in the page session only and returns to "this helmet only" after
*Reset simulation*.

## What you get without hardware

The dashboard starts in **Simulator** mode and generates realistic telemetry for two helmets.
Use the *Connection* dialog (top right) to switch scenarios — Normal Operation, Gas Leak Spike,
Helmet Removed, Heat Stress, Manual SOS, CO Leak, Low Oxygen, Low Battery, Signal Lost — or to
connect real hardware.

## Entry paths

| File | Purpose |
| --- | --- |
| `index.html` | Single page: telemetry cards, charts, map, event log, connection dialog |
| `css/app.css` | All styling (dark control-room theme, responsive breakpoints) |
| `js/app.js` | Simulator, alert evaluation, charts (canvas), rendering, transport clients |
| `serve.py` | Local static server (development only) |
| `docs/telemetry-schema.md` | Telemetry object, alert rules, command frames, transport guide |
| `docs/smart_helmet_esp32.ino` | Reference ESP32 sketch (WebServer + WebSocketsServer + sensors) |

## Data & storage

- **Browser only.** `localStorage` key `shcc.thresholds.v1` stores the alarm thresholds
  (gas warn/danger, temp, distance, battery, O₂). Nothing is sent to a server.
- **Device transports** (Connection dialog): HTTP polling, WebSocket, MQTT over WebSocket,
  ThingSpeak, or the built-in simulator. All telemetry stays in memory for the session.

## Public URLs

Not published yet. A static Hosted Deploy would serve the same files unchanged.

## Remaining / next steps

- Publish with an approved Hosted Deploy if a public URL is wanted.
- Optional: extend the ESP32 sketch so the telemetry payload can also be POSTed to a hosted endpoint.
