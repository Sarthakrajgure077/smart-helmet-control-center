# Smart Helmet for Miner Safety — Telemetry Schema & ESP32 Integration

Companion document for **Smart Helmet Control Center.html** (the control-room dashboard).
It defines the JSON telemetry payload the dashboard subscribes to, the downlink command frames
the ESP32 command panel sends, and a sample Arduino/PlatformIO sketch that speaks HTTP and
WebSocket.

The dashboard accepts telemetry in four ways — built-in simulator (default), **HTTP polling**,
**WebSocket**, and **MQTT over WebSocket** (plus a ThingSpeak read-only mapping). All of them use
the same JSON object below. Open **Connection** in the top bar to pick a source and enter its URL.

---

## 1. Telemetry object

One JSON object per sample, per helmet. UTF-8 text, no wrapper array, no envelope required.
Unknown keys are ignored; missing keys keep their previous value in the dashboard.

| Field | Type | Unit / range | Required | Meaning |
|---|---|---|---|---|
| `helmet` | string | e.g. `"HELMET-01"` | recommended | Device ID. The dashboard matches `HELMET-01`…`HELMET-03`; any other value updates the active helmet. Alias: `helmet_id`, `id`, `device`. |
| `gas_ppm` | number | ppm, 300–10000 | yes | MQ-series gas concentration (CH₄ / CO equivalent). Aliases: `gas`, `ch4_ppm`, `ppm`, `ch4`. |
| `o2_pct` | number | % O₂, 14–21 | no | Estimated oxygen percentage (no dedicated O₂ cell in the current build). Aliases: `o2`, `oxygen`, `o2_percent`. |
| `temp_c` | number | °C, −20–80 | yes | DHT11 ambient / helmet-internal temperature. Aliases: `temp`, `temperature`. |
| `humidity_pct` | number | % RH, 0–100 | no | DHT11 relative humidity. Aliases: `humidity`, `hum`, `rh`. |
| `distance_cm` | number | cm, 0–400 | yes | HC-SR04 ultrasonic gap between helmet shell and head (≈1–2 cm when worn). Aliases: `distance`, `dist_cm`, `dist`. |
| `worn` | boolean | `true` / `false` | alternative to `distance_cm` | Used only when no distance is sent: `true` → 1.2 cm, `false` → 6.0 cm. Alias: `helmet_worn`, `wearing`. |
| `lat` | number | degrees, −90–90 | yes for tracking | GY-NEO6MV2 latitude (WGS-84 decimal degrees). Alias: `latitude`. |
| `lng` | number | degrees, −180–180 | yes for tracking | GY-NEO6MV2 longitude. Aliases: `lon`, `longitude`. |
| `sats` | integer | 0–20 | recommended | Satellites in view. Alias: `satellites`. |
| `fix` | boolean | `true` / `false` | no | `false` forces `sats = 0` (GPS fix lost). Alias: `gps_fix`. |
| `battery_v` | number | V, 0–5 (3.25–4.2 typical Li-ion) | recommended | Battery voltage after the TP4056 charge module. Aliases: `battery`, `batt_v`, `voltage`. |
| `rssi` | number | dBm, −120 to −20 | recommended | Wi-Fi / ESP-NOW signal strength. Alias: `rssi_dbm`. |
| `sos` | boolean | `true` / `false` | recommended | Manual SOS panic push-button state. `true` latches a critical SOS incident. |
| `warmup_s` | integer | seconds, ≥ 0 | no | Remaining MQ-sensor heater warm-up; gas alarms are held until it reaches 0. Alias: `warmup`. |
| `ts` | string | ISO-8601 UTC | optional | Device sample time. The dashboard uses its receive clock for charts and logs. |

### JSON Schema (draft 2020-12)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://example.org/smart-helmet/telemetry.schema.json",
  "title": "Smart Helmet Telemetry",
  "type": "object",
  "required": ["helmet", "gas_ppm", "temp_c", "distance_cm", "lat", "lng", "battery_v", "rssi", "sos"],
  "properties": {
    "helmet":        { "type": "string", "examples": ["HELMET-01"] },
    "gas_ppm":       { "type": "number", "minimum": 0,    "maximum": 10000 },
    "o2_pct":        { "type": "number", "minimum": 0,    "maximum": 21 },
    "temp_c":        { "type": "number", "minimum": -20,  "maximum": 80 },
    "humidity_pct":  { "type": "number", "minimum": 0,    "maximum": 100 },
    "distance_cm":   { "type": "number", "minimum": 0,    "maximum": 400 },
    "worn":          { "type": "boolean" },
    "lat":           { "type": "number", "minimum": -90,  "maximum": 90 },
    "lng":           { "type": "number", "minimum": -180, "maximum": 180 },
    "sats":          { "type": "integer", "minimum": 0, "maximum": 20 },
    "fix":           { "type": "boolean" },
    "battery_v":     { "type": "number", "minimum": 0, "maximum": 5 },
    "rssi":          { "type": "number", "minimum": -120, "maximum": -20 },
    "sos":           { "type": "boolean" },
    "warmup_s":      { "type": "integer", "minimum": 0 },
    "ts":            { "type": "string", "format": "date-time" }
  }
}
```

### Example payloads

Normal operation:

```json
{
  "helmet": "HELMET-01",
  "gas_ppm": 520,
  "o2_pct": 20.6,
  "temp_c": 29.4,
  "humidity_pct": 58,
  "distance_cm": 1.4,
  "lat": 16.64752,
  "lng": 74.46813,
  "sats": 9,
  "fix": true,
  "battery_v": 4.06,
  "rssi": -68,
  "sos": false,
  "warmup_s": 0
}
```

Gas leak spike:

```json
{
  "helmet": "HELMET-01",
  "gas_ppm": 3400,
  "o2_pct": 20.1,
  "temp_c": 30.2,
  "humidity_pct": 60,
  "distance_cm": 1.5,
  "lat": 16.64754,
  "lng": 74.46809,
  "sats": 8,
  "battery_v": 4.03,
  "rssi": -69,
  "sos": false
}
```

---

## 2. Alert evaluation (control-center side)

Default thresholds can be changed live in the **Alert thresholds** form; saved values persist in
`localStorage` under `shcc.thresholds.v1`. Thresholds apply to all helmets.

| Rule | Default | Severity |
|---|---|---|
| `gas_ppm ≥ gasWarn` | 1000 ppm | Warning |
| `gas_ppm ≥ gasDanger` | 2500 ppm | Critical |
| `o2_pct ≤ o2Warn` / `≤ 18.0` | 19.5 / 18.0 % | Warning / Critical |
| `temp_c > tempWarn` | 40 °C | Critical (warn from 38 °C) |
| `humidity_pct ≥ 85` or `≤ 20` | — | Warning |
| `distance_cm > distMax` | 2 cm | Critical — helmet removed |
| `battery_v < battLow` / `< 3.3 V` | 3.5 V | Warning / Critical |
| `rssi < -85 dBm` / link timeout | 3 × poll interval, min 6 s | Warning / Critical |
| `sos = true` | — | Critical — manual SOS |

Every crossing writes an **Alert & event log** row (timestamp, severity, helmet, event text,
acknowledgment status). Resolved conditions write a `Resolved` row; operator actions and commands
write `Info` rows. CSV export uses the history samples
(`timestamp_iso, helmet_id, gas_ppm, o2_pct_est, temp_c, humidity_pct, distance_cm, helmet_worn, lat, lng, battery_v, rssi_dbm, sample_status`).

**Automatic alarm relay (center → helmet).** When a limit is crossed for the first time — gas
warning/danger, oxygen low/depleted, heat stress, helmet removed, low battery, weak/lost link or
SOS — the dashboard immediately sends a `sound_alarm` command frame (see section 3) to the helmet
and logs `Center → helmet alarm sent`. That frame turns the helmet's piezo buzzer and LED strobe
on. Acknowledging the alarm (`ack_alarm`) silences them while the condition stays on the
dashboard; when every condition has cleared the dashboard sends `clear_alarm` and the helmet goes
back to monitoring. The relay can be switched off in the command panel (`Auto-sound helmet buzzer
+ strobe on any limit crossing`), and the helmet's own firmware keeps its local threshold check
either way.

---

## 3. Command frames (dashboard → ESP32)

The **ESP32 command panel** and the automatic alarm relay build one JSON command frame per action.
With a WebSocket source connected it is sent as one text frame on the open socket; in simulator
mode the same behavior is applied to the built-in model. Over HTTP polling the control center does
not send commands (use a WebSocket link or the identical fields on `POST /command`).

Automatic threshold alarm (sent as soon as a limit is crossed):

```json
{
  "type": "command",
  "helmet": "HELMET-01",
  "ts": "2026-12-27T18:22:01.000Z",
  "cmd": "sound_alarm",
  "level": "crit",
  "reason": "gas",
  "reasons": ["gas"],
  "buzzer": true,
  "strobe": true,
  "auto": true
}
```

Operator acknowledgement:

```json
{
  "type": "command",
  "helmet": "HELMET-01",
  "ts": "2026-12-27T18:22:09.000Z",
  "cmd": "ack_alarm",
  "level": "crit"
}
```

| `cmd` | Extra fields | Device action |
|---|---|---|
| `sound_alarm` | `level`: `"warn"` / `"crit"`; `reason`: alarm key (`gas`, `o2`, `temp`, `hum`, `comp`, `batt`, `sos`, `gps`, `link`); optional `reasons` array, `buzzer`, `strobe`, `auto` | Sent automatically by the dashboard on a new threshold crossing (unless the auto-alarm relay is switched off). Turn the piezo buzzer and LED strobe on and show the alarm on the LCD. |
| `clear_alarm` | — | Sent automatically when every alarm condition has cleared. Stop the buzzer/strobe and return to live readings. |
| `ack_alarm` | `level`: `"warn"` / `"crit"` | Acknowledge the active alarm: stop the piezo buzzer and LED strobe until a new alarm starts. The condition stays on the LCD/telemetry. |
| `reset_sos` | — | Clear the latched manual SOS incident and re-arm the panic switch. |
| `set_interval` | `interval_s`: integer 1–60 | Set the telemetry publish / refresh interval (seconds) for both the device loop and the dashboard poll loop. |
| `lcd_message` | `line1`, `line2`: strings, ≤ 16 chars each | Show an operator message on the 16×2 LCD for 15 s, then return to live readings. The dashboard's **Helmet screen** section mirrors the same 16×2 display in large type and offers quick messages. |

### JSON Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://example.org/smart-helmet/command.schema.json",
  "title": "Smart Helmet Command",
  "type": "object",
  "required": ["type", "helmet", "cmd"],
  "properties": {
    "type":   { "const": "command" },
    "helmet": { "type": "string" },
    "ts":     { "type": "string", "format": "date-time" },
    "cmd":    { "enum": ["sound_alarm", "clear_alarm", "ack_alarm", "reset_sos", "set_interval", "lcd_message"] },
    "level":  { "enum": ["warn", "crit"] },
    "reason": { "enum": ["sos", "gas", "o2", "temp", "hum", "comp", "batt", "gps", "link"] },
    "reasons": { "type": "array", "items": { "type": "string" } },
    "buzzer": { "type": "boolean" },
    "strobe": { "type": "boolean" },
    "auto":   { "type": "boolean" },
    "interval_s": { "type": "integer", "minimum": 1, "maximum": 60 },
    "line1":  { "type": "string", "maxLength": 16 },
    "line2":  { "type": "string", "maxLength": 16 }
  }
}
```

Device acknowledgment of a command is an ordinary telemetry sample reflecting the new state
(e.g. `distance_cm`, `sos: false`); the dashboard logs the send and marks the alert acknowledged.

---

## 4. Transport guide

**HTTP polling** — set source **HTTP polling**, enter `http://192.168.4.1/telemetry` (GET or POST),
interval 0.5–300 s. The device must answer with the telemetry object and send CORS headers when
the page is opened from another origin:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: Content-Type
Access-Control-Allow-Methods: GET, POST, OPTIONS
```

**WebSocket** — set source **WebSocket**, enter `ws://192.168.4.1:81/`. Every text frame is one
telemetry object. The device accepts command frames on the same socket and should reply with a
fresh telemetry frame. The page reconnects every 3 s if the socket closes.

**MQTT over WebSocket** — broker `ws://broker.local:8083/mqtt`, topic `helmet/01/telemetry`,
subprotocol `mqtt`, QoS 0, same JSON payload.

**ThingSpeak** — read-only: field1 gas ppm, field2 temperature °C, field3 humidity % RH,
field4 distance cm, field5 latitude, field6 longitude, field7 battery V, field8 O₂ %.

**Demo scenarios** (built in, no hardware): `Normal Operation`, `Gas Leak Spike`,
`Helmet Removed`, `Heat Stress > 40 °C`, `Manual SOS Panic`, plus `CO Leak`, `Low Oxygen`,
`Low Battery`, `Signal Lost`. Each scenario jumps the active helmet to a representative state so
every card, the LCD mirror, the buzzer/strobe mirror, the charts and the event log respond at once.

---

## 5. Sample ESP32 sketch (Arduino / PlatformIO)

A complete, commented sample is delivered alongside this document as
`smart_helmet_esp32.ino`. It uses the ESP32 Arduino core with:

- `WebServer` on port 80 — `GET /telemetry` returns the telemetry JSON, `POST /command` accepts a
  command frame, both with CORS headers.
- `WebSocketsServer` (links2004) on port 81 — broadcasts telemetry every `intervalS` seconds and
  receives command frames from the control center.
- MQ-series gas sensor on an ADC pin, DHT11, HC-SR04, GY-NEO6MV2 GPS on a second UART, TP4056 /
  divider battery ADC, SOS panic button with latch, piezo buzzer, warning LED, and a 16×2 I²C LCD.

`platformio.ini` for the sketch:

```ini
[env:esp32dev]
platform = espressif32
board = esp32dev
framework = arduino
monitor_speed = 115200
lib_deps =
  bblanchon/ArduinoJson@^6.21.5
  links2004/WebSockets@^2.4.1
  adafruit/DHT sensor library@^1.4.6
  adafruit/Adafruit Unified Sensor@^1.1.14
  marcoschwartz/LiquidCrystal_I2C@^1.1.4
build_flags = -DCORE_DEBUG_LEVEL=0
```

Arduino IDE users install the same four libraries from the Library Manager, select **ESP32 Dev
Module**, paste the `.ino`, fill `WIFI_SSID` / `WIFI_PASS`, and upload.

### Minimal integration core (excerpt)

```cpp
// Build one telemetry object (see the .ino for sensor reads and pin map)
StaticJsonDocument<512> buildTelemetry() {
  StaticJsonDocument<512> doc;
  doc["helmet"]       = HELMET_ID;
  doc["gas_ppm"]      = gasPpm;
  doc["o2_pct"]       = o2Pct;
  doc["temp_c"]       = tempC;
  doc["humidity_pct"] = humidityPct;
  doc["distance_cm"]  = distanceCm;
  doc["lat"]          = lat;
  doc["lng"]          = lng;
  doc["sats"]         = sats;
  doc["fix"]          = fix;
  doc["battery_v"]    = batteryV;
  doc["rssi"]         = WiFi.RSSI();
  doc["sos"]          = sosLatched;
  doc["warmup_s"]     = warmupLeft;
  return doc;
}

// Apply a command frame from the control center
void applyCommand(JsonObject c) {
  const char* cmd = c["cmd"] | "";
  if (strcmp(cmd, "sound_alarm") == 0) {      // automatic center alarm on a limit crossing
    centerLevel = strcmp(c["level"] | "warn", "crit") == 0 ? 2 : 1;
    centerAlarmUntil = millis() + 30000UL;    // failsafe: clears after 30 s without refresh
    ackSilenced = false;
  } else if (strcmp(cmd, "clear_alarm") == 0) {
    centerLevel = 0;
    centerAlarmUntil = 0;
  } else if (strcmp(cmd, "ack_alarm") == 0) {
    ackSilenced = true;                       // mute buzzer + LED until a new alarm
  } else if (strcmp(cmd, "reset_sos") == 0) {
    sosLatched = false;                       // clear the latched SOS incident
  } else if (strcmp(cmd, "set_interval") == 0) {
    intervalS = constrain(c["interval_s"] | 2, 1, 60);
  } else if (strcmp(cmd, "lcd_message") == 0) {
    lcdMsg1 = String((const char*)(c["line1"] | ""));
    lcdMsg2 = String((const char*)(c["line2"] | ""));
    lcdMsgUntil = millis() + 15000;           // show for 15 s
  }
}

// WebSocket: one JSON telemetry object per frame, commands parsed the other way
void webSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_TEXT) {
    StaticJsonDocument<256> c;
    if (deserializeJson(c, payload, len) == DeserializationError::Ok) {
      if (strcmp(c["type"] | "", "command") == 0) applyCommand(c.as<JsonObject>());
    }
  } else if (type == WStype_CONNECTED) {
    publishTelemetry();                       // send one sample right away
  }
}
```

Field-by-field behavior and ranges are in section 1; the full sketch adds sensor reads, LCD
rendering, alarm priority (SOS → gas danger → O₂ → heat → helmet off → low battery), and the
HTTP endpoints.
