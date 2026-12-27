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
