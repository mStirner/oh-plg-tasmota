# Introduction
OpenHaus plugin for [Tasmota](https://tasmota.github.io) devices.

- **HTTP** (`/cm?cmnd=…` over the connector): commands + polling, works without MQTT
- **MQTT** (optional): live states, received IR codes, discovery of new devices
- Relays (`POWER`, `POWER1..n`): on/off/toggle
- Lights: dimmer, color temperature, color
- Shutters: open/close/stop/position
- All sensors of `Status 10` / `tele/SENSOR` as states (temperature, humidity, energy, …), new sensors are added on the fly
- **IR** (tasmota-ir build): send (protocol/bits/data or raw JSON), presets as commands, last received code as state
- Any Tasmota command (`COMMAND`)
- Web password from the vault, `enabled: false` respected, no dependencies

The endpoint is built from `Status 0` of the device, so it has exactly what the device can do.

# Setup
1. On the first start the plugin adds a device **"Tasmota"** with the dummy IP `127.5.5.1` (port 80, label `tasmota=true`).
   Set the IP of your Tasmota device on its interface.
2. The plugin reads `Status 0`, creates the endpoint and a vault "&lt;name&gt; (Tasmota)".
   If the device has a web password (`WebPassword`), enter it there (secret `PASSWORD`, user is `admin`).

More devices: add them by hand (ETHERNET interface tcp port 80, label `tasmota=true`), or let MQTT discovery add them (see below).

## MQTT (optional)
If the Tasmota device has an MQTT host set (`MqttHost`) and sends to the broker OpenHaus is connected to, the plugin
subscribes to `tele/<topic>/…` and `stat/<topic>/…` (from `FullTopic`, `Prefix2`, `Prefix3`) via the MQTT component:

| Topic | |
|---|---|
| `tele/<topic>/STATE` | relays, dimmer, color, WiFi |
| `tele/<topic>/SENSOR` | sensors |
| `tele/<topic>/LWT` | `ONLINE` |
| `stat/<topic>/RESULT`, `stat/<topic>/POWERn` | answers to commands, also from the Tasmota web UI/buttons |
| `…/RESULT` with `IrReceived` | state `IR_RECEIVED` |

With MQTT the plugin polls only every 5 min instead of every 30 s.
**Discovery:** Tasmota's native discovery (`SetOption19 0`, default) publishes `tasmota/discovery/<MAC>/config`, the plugin adds unknown devices
(name, IP, label `tasmota-mac=<MAC>`).
Without MQTT everything works except receiving IR codes and discovery (HTTP can not push).

# Endpoint
States: `ONLINE`, `POWER`/`POWER1..n`, `DIMMER`, `CT`, `COLOR`, `HSBCOLOR`, `SHUTTERn_POSITION`, `RSSI`, `IR_RECEIVED` and one state per
sensor value, e.g. `AM2301_TEMPERATURE`, `ENERGY_POWER`, `ENERGY_TODAY` (path of the JSON key, arrays with index: `ENERGY_POWER_1`).

| Command | Params | Tasmota |
|---|---|---|
| `POWERn_ON` / `_OFF` / `_TOGGLE` | | `Power1 ON` … |
| `DIMMER` | `dimmer` 0-100 | `Dimmer 50` |
| `CT` | `ct` 153-500 | `CT 300` |
| `COLOR` | `color` e.g. `FF8800` | `Color FF8800` |
| `SHUTTERn_OPEN` / `_CLOSE` / `_STOP` / `_POSITION` | `position` 0-100 | `ShutterOpen1` … |
| `IR_SEND` | `protocol` (dropdown), `bits`, `data`, `repeat` | `IRsend {"Protocol":"SAMSUNG","Bits":32,"Data":"0xE0E040BF"}` |
| `IR_RAW` | `json` | `IRsend <json>`, e.g. with `Repeat` or `DataLSB` |
| `IR_<NAME>` | | preset from a device label, see below |
| `COMMAND` | `command` e.g. `Backlog Power1 ON; Delay 10; Power1 OFF` | sent as is |

Answers update the states right away. `IRsend` answering anything but `Done` (e.g. unsupported protocol) fails with `EIR`.

## IR presets (e.g. TV on/off)
Add labels to the Tasmota device, one command per label, format `ir=<name>|<protocol>|<bits>|<data>[|<repeat>]`:

```
ir=TV an|SAMSUNG|32|0xE0E09966
ir=TV aus|SAMSUNG|32|0xE0E019E6
```

gives the commands `IR_TV_AN` and `IR_TV_AUS` (added to the existing endpoint when the labels change).

The optional `repeat` sends the code again n times (`IRsend` `"Repeat"`), like holding the key, e.g. volume to 0
(volume can not go below 0, so enough repeats always end at 0, whatever the volume was):
```
ir=TV|SAMSUNG|32|0xE0E0D827
ir=Volume 0|SAMSUNG|32|0xE0E0D02F|50
```
Commands with more than 10 repeats are answered right away (each frame takes ~110 ms, longer than the 2 s command timeout), errors are logged.
`IR_SEND` has a `repeat` param too (endpoints created by 1.0.0 do not get it, use a label or `IR_RAW` with `"Repeat"`).
`0xE0E09966` / `0xE0E019E6` are Samsung's discrete power on/off codes (the remote only has the toggle `0xE0E040BF`).
They work on most Samsung TVs, but are not on the remote, so they can not be "learned": just try them.
To learn other codes, point the remote at the IR receiver of the Tasmota device and read `IR_RECEIVED` (needs MQTT) or the Tasmota console.

## Tool: Samsung IR codes
`tools/samsung-ir.js` (no dependencies) converts Samsung command bytes to the 32 bit codes Tasmota needs, decodes codes and sends them:

```sh
node tools/samsung-ir.js list                          # known codes + label lines for the Tasmota device
node tools/samsung-ir.js code 0xE9                     # command byte -> 0xE0E09768
node tools/samsung-ir.js decode 0xE0E09768             # -> address 0x07, command 0xE9 (HDMI 1)
node tools/samsung-ir.js send 192.168.2.116 "HDMI 2"   # send via Tasmota HTTP (name, 0xCMD or full code), --password <pw>
```

Samsung frames are 4 bytes sent LSB first: address, address, command, inverted command. Tasmota shows the bits in send order,
so every byte appears bit-reversed: address `0x07` → `E0`, command `0xE9` → `97` + inverted `68` → `0xE0E09768`.
Command bytes (incl. the hidden discrete ones in brackets): [edaboard: IR command for shutting down television](https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/),
more Samsung code sets (Pronto/CCF): [Remote Central](https://files.remotecentral.com/browser/type-1/television/samsung/list-index.html).
Status in `list`: `verified` = tested on a UE60J6240 (2015), `common` = keys of the normal remote, `edaboard` = from the list, try it.

**Archived sources:** `docs/sources-samsung-ir.md` has the protocol, all command bytes of the edaboard list with their Tasmota codes, and Wayback Machine snapshots of the sources (in case the pages disappear).

Discrete codes on the UE60J6240: power on `0xE0E09966`, off `0xE0E019E6`, HDMI 1 `0xE0E09768`, HDMI 2 `0xE0E07D82`
(switch even without signal on the input).

## Idea: presets in dot notation (not implemented)
The backend can read labels in dot notation (`Labels.deserialize()` / `device.labels.parse()`). Presets could look like this:
```
ir.tv_an.protocol=SAMSUNG
ir.tv_an.bits=32
ir.tv_an.data=0xE0E09966
```
→ `{ "ir": { "tv_an": { "protocol": "SAMSUNG", "bits": "32", "data": "0xE0E09966" } } }` → command `IR_TV_AN`, easy to extend (`repeat`, …).
Arrays of objects do **not** work (`ir.cmds[].name=…`): `[]` is only supported on the last part of the key, in the middle it is ignored and all entries end up in one object (the last one wins).

# Development
Add plugin item via HTTP API:<br />
[PUT] `http://{{HOST}}:{{PORT}}/api/plugins/`
```json
{
   "name": "Tasmota",
   "version": "1.0.1",
   "intents": [
      "devices",
      "endpoints",
      "vault",
      "mqtt"
   ],
   "uuid": "85fe2bf8-5d3a-4602-8f43-2cde205430dd"
}
```

Mount the source code into the backend plugins folder
```sh
sudo mount --bind ~/projects/OpenHaus/plugins/oh-plg-tasmota/ ~/projects/OpenHaus/backend/plugins/85fe2bf8-5d3a-4602-8f43-2cde205430dd/
```

Tests (fake Tasmota over HTTP, MQTT messages, real backend item classes, no database):
```sh
OH_BACKEND=~/projects/OpenHaus/backend npm test
```

Works with the MQTT component before and after the base topic rework (`topic` / `base`).
