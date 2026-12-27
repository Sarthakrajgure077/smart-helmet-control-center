/*
 * Smart Helmet for Miner Safety — ESP32 control-center integration sample
 * ---------------------------------------------------------------------
 * Target : ESP32 DevKit V1 (Arduino core 2.x, PlatformIO env esp32dev)
 *
 * Libraries (PlatformIO lib_deps):
 *   bblanchon/ArduinoJson@^6.21.5
 *   links2004/WebSockets@^2.4.1
 *   adafruit/DHT sensor library@^1.4.6
 *   adafruit/Adafruit Unified Sensor@^1.1.14
 *   marcoschwartz/LiquidCrystal_I2C@^1.1.4
 *
 * Endpoints served by the helmet:
 *   GET  http://<esp32>/telemetry   -> one JSON telemetry object (HTTP polling mode)
 *   POST http://<esp32>/command     -> one JSON command object, answers {"ok":true}
 *   ws://<esp32>:81/                -> telemetry frames every intervalS, accepts command frames
 *
 * Paired with "Smart Helmet Control Center.html":
 *   - Connection -> HTTP polling -> http://192.168.4.1/telemetry   (or your LAN IP)
 *   - Connection -> WebSocket    -> ws://192.168.4.1:81/
 *   - Command panel sends: ack_alarm, reset_sos, set_interval, lcd_message
 *   - Alarm relay sends automatically: sound_alarm (on a limit crossing), clear_alarm (when clear)
 *
 * Field names, units and command frames match "Smart Helmet Telemetry Schema.md".
 * Pin numbers below are a working reference map — adjust to the PCB you build.
 */

#include <WiFi.h>
#include <WebServer.h>
#include <WebSocketsServer.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <DHT.h>

/* ------------------------------ configuration ------------------------------ */
const char* WIFI_SSID = "COAL_MINE_AP";
const char* WIFI_PASS = "change-me";
const char* HELMET_ID = "HELMET-01";

// Safety thresholds — keep in step with the dashboard defaults
const float GAS_WARN   = 1000.0f;   // ppm
const float GAS_DANGER = 2500.0f;   // ppm
const float TEMP_LIMIT = 40.0f;     // °C heat stress
const float DIST_MAX      = 2.0f;   // cm, helmet worn compliance
const float BATT_LOW      = 3.5f;   // V warning
const float BATT_CRIT     = 3.3f;   // V critical
const unsigned long WARMUP_MS = 24000UL;  // MQ gas sensor heater warm-up

// Pin map (reference)
const int MQ_PIN     = 34;  // analog in, MQ-series gas sensor output
const int DHT_PIN    = 4;   // DHT11 data
const int TRIG_PIN   = 5;   // HC-SR04 trigger
const int ECHO_PIN   = 18;  // HC-SR04 echo
const int SOS_PIN    = 19;  // manual SOS button, active LOW (INPUT_PULLUP)
const int BUZZER_PIN = 25;  // piezo buzzer
const int LED_PIN    = 26;  // warning LED / strobe
const int BATT_PIN   = 35;  // battery divider (1:1) to ADC
const int GPS_RX     = 16;  // GY-NEO6MV2 TX -> ESP32 RX2
const int GPS_TX     = 17;  // GY-NEO6MV2 RX <- ESP32 TX2

/* ------------------------------ state ------------------------------ */
WebServer server(80);
WebSocketsServer webSocket(81);
LiquidCrystal_I2C lcd(0x27, 16, 2);
DHT dht(DHT_PIN, DHT11);
HardwareSerial GPSSerial(2);

float gasPpm = 470.0f;
float o2Pct = 20.8f;
float tempC = 28.4f;
float humidityPct = 57.0f;
float distanceCm = 1.4f;
double lat = 16.64752;
double lng = 74.46813;
int sats = 0;
bool fix = false;
float batteryV = 4.06f;

bool sosLatched = false;
bool ackSilenced = false;
int centerLevel = 0;                    // automatic alarm relay frame from the dashboard
unsigned long centerAlarmUntil = 0;     // failsafe auto-clear after 30 s
String lastAlarmKey = "";
int alarmLevel = 0;
String lcdLine2Fallback = "HELMET ON - OK";

unsigned long intervalS = 2;          // telemetry publish interval (set by set_interval)
unsigned long lastPublish = 0;
unsigned long lastSensorRead = 0;
unsigned long lastLcdDraw = 0;
int warmupLeft = 24;

String lcdMsg1 = "";
String lcdMsg2 = "";
unsigned long lcdMsgUntil = 0;
bool justConnected = false;

String gpsLine = "";
String lcdShown1 = "";
String lcdShown2 = "";

/* ------------------------------ helpers ------------------------------ */
String pad16(String s) {
  if (s.length() > 16) s = s.substring(0, 16);
  while (s.length() < 16) s += ' ';
  return s;
}

String nmeaField(const String& line, int index) {
  int start = 0, count = 0;
  for (int i = 0; i <= (int)line.length(); i++) {
    if (i == (int)line.length() || line.charAt(i) == ',') {
      if (count == index) return line.substring(start, i);
      count++;
      start = i + 1;
    }
  }
  return "";
}

double nmeaToDeg(const String& val, const String& hemi) {
  int dot = val.indexOf('.');
  if (dot < 3) return 0.0;
  int degLen = dot - 2;
  double deg = val.substring(0, degLen).toDouble();
  double min = val.substring(degLen).toDouble();
  double d = deg + min / 60.0;
  if (hemi == "S" || hemi == "W") d = -d;
  return d;
}

void parseNmea(const String& line) {
  if (line.startsWith("$GPRMC") || line.startsWith("$GNRMC")) {
    String status = nmeaField(line, 2);
    if (status == "A") {
      fix = true;
      lat = nmeaToDeg(nmeaField(line, 3), nmeaField(line, 4));
      lng = nmeaToDeg(nmeaField(line, 5), nmeaField(line, 6));
    } else {
      fix = false;
    }
  } else if (line.startsWith("$GPGGA") || line.startsWith("$GNGGA")) {
    int q = nmeaField(line, 6).toInt();
    fix = q > 0;
    sats = nmeaField(line, 7).toInt();
    if (fix) {
      lat = nmeaToDeg(nmeaField(line, 2), nmeaField(line, 3));
      lng = nmeaToDeg(nmeaField(line, 4), nmeaField(line, 5));
    }
  }
}

void readGps() {
  while (GPSSerial.available()) {
    char c = (char)GPSSerial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      if (gpsLine.length() > 6) parseNmea(gpsLine);
      gpsLine = "";
    } else if (gpsLine.length() < 100) {
      gpsLine += c;
    }
  }
}

float readUltrasonic() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long dur = pulseIn(ECHO_PIN, HIGH, 30000UL);
  if (dur == 0) return distanceCm;
  return dur * 0.034f / 2.0f;
}

void readSensors() {
  // MQ gas sensor: raw ADC -> approximate ppm. Calibrate R0 in clean air for your sensor.
  int raw = analogRead(MQ_PIN);
  float vppm = map(raw, 0, 4095, 300, 10000);
  gasPpm = constrain(vppm, 300.0f, 10000.0f);

  // Estimated O2 load from gas concentration (no dedicated O2 cell in this build)
  o2Pct = constrain(20.9f - (gasPpm / 10000.0f) * 4.2f, 14.0f, 21.0f);

  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (!isnan(t)) tempC = t;
  if (!isnan(h)) humidityPct = h;

  distanceCm = readUltrasonic();

  // Battery divider 1:1 -> 2x ADC voltage
  float bv = analogRead(BATT_PIN) * (3.3f / 4095.0f) * 2.0f;
  if (bv > 0.5f) batteryV = constrain(bv, 0.0f, 4.3f);

  // Manual SOS panic button latches until reset_sos
  if (digitalRead(SOS_PIN) == LOW) sosLatched = true;

  // Heater warm-up countdown
  if (WARMUP_MS > millis()) {
    warmupLeft = (int)((WARMUP_MS - millis() + 999UL) / 1000UL);
  } else {
    warmupLeft = 0;
  }

  readGps();
}

/* ------------------------------ alarm + LCD ------------------------------ */
void evaluateAlarm() {
  String key = "ok";
  int lvl = 0;
  String msg = "HELMET ON - OK";

  if (sosLatched) {
    key = "sos"; lvl = 2; msg = "!! SOS ALARM !!";
  } else if (warmupLeft == 0 && gasPpm >= GAS_DANGER) {
    key = "gasd"; lvl = 2; msg = "!! GAS DANGER !!";
  } else if (warmupLeft == 0 && gasPpm >= GAS_WARN) {
    key = "gasw"; lvl = 1; msg = "GAS WARNING";
  } else if (tempC > TEMP_LIMIT) {
    key = "temp"; lvl = 2; msg = "!! HEAT STRESS !!";
  } else if (distanceCm > DIST_MAX) {
    key = "comp"; lvl = 2; msg = "!! HELMET OFF !!";
  } else if (batteryV < BATT_CRIT) {
    key = "batc"; lvl = 2; msg = "!! LOW BATT !!";
  } else if (batteryV < BATT_LOW) {
    key = "batw"; lvl = 1; msg = "BATTERY LOW";
  }

  // Center alarm relay: sound_alarm from the dashboard forces the buzzer + strobe on
  if (centerAlarmUntil > 0 && (long)(millis() - centerAlarmUntil) >= 0) {
    centerLevel = 0;
    centerAlarmUntil = 0;
  }
  if (centerLevel > lvl) {
    lvl = centerLevel;
    key = "centre";
    msg = centerLevel >= 2 ? "!! CENTER ALARM !!" : "CENTER ALARM";
  }

  // A new or escalated alarm re-arms the buzzer and strobe after an acknowledgement
  if (key != lastAlarmKey) {
    if (key != "ok") ackSilenced = false;
    lastAlarmKey = key;
  }

  alarmLevel = lvl;
  lcdLine2Fallback = msg;

  bool audible = (lvl > 0) && !ackSilenced;
  if (!audible) {
    digitalWrite(BUZZER_PIN, LOW);
    digitalWrite(LED_PIN, LOW);
  } else if (lvl == 2) {
    digitalWrite(BUZZER_PIN, HIGH);
    digitalWrite(LED_PIN, HIGH);
  } else {
    bool beat = ((millis() / 400UL) % 2UL) == 0;
    digitalWrite(BUZZER_PIN, beat ? HIGH : LOW);
    digitalWrite(LED_PIN, beat ? HIGH : LOW);
  }
}

void drawLcd() {
  String l1, l2;
  if (lcdMsgUntil > 0 && millis() < lcdMsgUntil) {
    l1 = pad16(lcdMsg1);
    l2 = pad16(lcdMsg2);
  } else {
    char buf[24];
    if (warmupLeft > 0) {
      snprintf(buf, sizeof(buf), "MQ WARM-UP %02d:%02d", warmupLeft / 60, warmupLeft % 60);
      l1 = pad16(String(buf));
    } else {
      snprintf(buf, sizeof(buf), "GAS %04dppm %02dC", (int)gasPpm, (int)tempC);
      l1 = pad16(String(buf));
    }
    l2 = pad16(lcdLine2Fallback);
  }
  if (l1 != lcdShown1) {
    lcd.setCursor(0, 0);
    lcd.print(l1);
    lcdShown1 = l1;
  }
  if (l2 != lcdShown2) {
    lcd.setCursor(0, 1);
    lcd.print(l2);
    lcdShown2 = l2;
  }
}

/* ------------------------------ telemetry + commands ------------------------------ */
String buildTelemetryJson() {
  StaticJsonDocument<512> doc;
  doc["helmet"]       = HELMET_ID;
  doc["gas_ppm"]      = roundf(gasPpm);
  doc["o2_pct"]       = o2Pct;
  doc["temp_c"]       = tempC;
  doc["humidity_pct"] = humidityPct;
  doc["distance_cm"]  = distanceCm;
  doc["lat"]          = lat;
  doc["lng"]          = lng;
  doc["sats"]         = sats;
  doc["fix"]          = fix;
  doc["battery_v"]    = batteryV;
  doc["rssi"]         = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : -100;
  doc["sos"]          = sosLatched;
  doc["warmup_s"]     = warmupLeft;

  String out;
  serializeJson(doc, out);
  return out;
}

String applyCommand(JsonObject c) {
  const char* cmd = c["cmd"] | "";
  if (strcmp(cmd, "sound_alarm") == 0) {
    centerLevel = (strcmp(c["level"] | "warn", "crit") == 0) ? 2 : 1;
    centerAlarmUntil = millis() + 30000UL;   // failsafe: clears after 30 s without refresh
    ackSilenced = false;                     // re-arm / force buzzer + strobe on
    return String("sound_alarm");
  }
  if (strcmp(cmd, "clear_alarm") == 0) {
    centerLevel = 0;
    centerAlarmUntil = 0;
    return String("clear_alarm");
  }
  if (strcmp(cmd, "ack_alarm") == 0) {
    ackSilenced = true;                     // mute buzzer + LED strobe until a new alarm
    return String("ack_alarm");
  }
  if (strcmp(cmd, "reset_sos") == 0) {
    sosLatched = false;                     // clear latched SOS incident, re-arm button
    lastAlarmKey = "";
    return String("reset_sos");
  }
  if (strcmp(cmd, "set_interval") == 0) {
    long v = c["interval_s"] | 2;
    intervalS = (unsigned long)constrain(v, 1, 60);
    return String("set_interval");
  }
  if (strcmp(cmd, "lcd_message") == 0) {
    lcdMsg1 = String((const char*)(c["line1"] | ""));
    lcdMsg2 = String((const char*)(c["line2"] | ""));
    lcdMsg1 = lcdMsg1.substring(0, 16);
    lcdMsg2 = lcdMsg2.substring(0, 16);
    lcdMsgUntil = millis() + 15000UL;       // show for 15 s
    return String("lcd_message");
  }
  return String("");
}

String handleCommandPayload(const char* payload, size_t len) {
  StaticJsonDocument<256> c;
  DeserializationError err = deserializeJson(c, payload, len);
  if (err) return String("{\"ok\":false,\"error\":\"bad json\"}");
  JsonObject obj = c.as<JsonObject>();
  const char* type = obj["type"] | "";
  if (strcmp(type, "command") != 0) return String("{\"ok\":false,\"error\":\"not a command\"}");
  const char* helmet = obj["helmet"] | "";
  if (helmet[0] && strcmp(helmet, HELMET_ID) != 0) {
    return String("{\"ok\":false,\"error\":\"wrong helmet\"}");
  }
  String done = applyCommand(obj);
  if (done.length() == 0) return String("{\"ok\":false,\"error\":\"unknown cmd\"}");
  String out = "{\"ok\":true,\"cmd\":\"" + done + "\"}";
  return out;
}

void publishTelemetry() {
  String json = buildTelemetryJson();
  webSocket.broadcastTXT(json);
  lastPublish = millis();
}

/* ------------------------------ WebSocket ------------------------------ */
void webSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED) {
    justConnected = true;                   // publish from loop (safe outside the callback)
  } else if (type == WStype_TEXT) {
    if (len == 0) return;
    String reply = handleCommandPayload((const char*)payload, len);
    webSocket.sendTXT(num, reply);
    if (reply.indexOf("\"ok\":true") >= 0) {
      drawLcd();
      evaluateAlarm();
    }
  }
}

/* ------------------------------ HTTP ------------------------------ */
void sendCors() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

void handleTelemetryGet() {
  sendCors();
  server.send(200, "application/json", buildTelemetryJson());
}

void handleTelemetryAny() {
  if (server.method() == HTTP_OPTIONS) {
    sendCors();
    server.send(204);
    return;
  }
  handleTelemetryGet();
}

void handleCommandPost() {
  sendCors();
  if (server.method() == HTTP_OPTIONS) {
    server.send(204);
    return;
  }
  if (!server.hasArg("plain")) {
    server.send(400, "application/json", "{\"ok\":false,\"error\":\"empty body\"}");
    return;
  }
  String body = server.arg("plain");
  String reply = handleCommandPayload(body.c_str(), body.length());
  server.send(reply.indexOf("\"ok\":true") >= 0 ? 200 : 400, "application/json", reply);
  if (reply.indexOf("\"ok\":true") >= 0) {
    drawLcd();
    evaluateAlarm();
  }
}

/* ------------------------------ setup + loop ------------------------------ */
void setup() {
  Serial.begin(115200);
  pinMode(SOS_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);
  pinMode(TRIG_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  digitalWrite(LED_PIN, LOW);

  dht.begin();
  Wire.begin();
  lcd.init();
  lcd.backlight();
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(pad16("SMART HELMET"));
  lcd.setCursor(0, 1);
  lcd.print(pad16("BOOTING..."));

  GPSSerial.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  unsigned long waitStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - waitStart < 20000UL) {
    delay(300);
  }
  Serial.print("IP: ");
  Serial.println(WiFi.localIP());

  server.on("/telemetry", HTTP_ANY, handleTelemetryAny);
  server.on("/command", HTTP_POST, handleCommandPost);
  server.on("/command", HTTP_OPTIONS, handleCommandPost);
  server.begin();

  webSocket.begin();
  webSocket.onEvent(webSocketEvent);

  readSensors();
  evaluateAlarm();
  drawLcd();
  lastPublish = millis();
}

void loop() {
  server.handleClient();
  webSocket.loop();

  if (millis() - lastSensorRead >= 500UL) {
    lastSensorRead = millis();
    readSensors();
    evaluateAlarm();
    drawLcd();
  }

  if (justConnected || millis() - lastPublish >= intervalS * 1000UL) {
    justConnected = false;
    publishTelemetry();
  }
}
