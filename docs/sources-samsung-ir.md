# Quellen: Samsung IR-Codes

Archiviert am 15.12.2026, weil Forenbeiträge und Codesammlungen gerne verschwinden.
Hier stehen die **Fakten** (Protokoll, Befehlsbytes, Funktionen) in eigener Aufbereitung, keine Kopie der Seiten.
Die Originale sind über die Wayback-Machine-Snapshots erreichbar, auch wenn die Seiten offline gehen.

## Quellen

| Quelle | Original | Snapshot (Wayback Machine) |
|---|---|---|
| edaboard, Beitrag von „hexreader“ vom 06.08.2015 („IR Command for shuting down Television“), Fernbedienung AA59-00581A | https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/ | http://web.archive.org/web/20250117154613/https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/ |
| Remote Central, Samsung-TV-Codesätze (Pronto/CCF für Universalfernbedienungen, viele mit diskreten Eingangs- und Ein/Aus-Codes) | https://files.remotecentral.com/browser/type-1/television/samsung/list-index.html | http://web.archive.org/web/20160322152105/http://files.remotecentral.com:80/browser/type-1/television/samsung/list-index.html |

### Links

- edaboard (Befehlsbytes, Protokoll): [Original](https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/) · [Snapshot 17.01.2025](http://web.archive.org/web/20250117154613/https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/)
  - https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/
  - http://web.archive.org/web/20250117154613/https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/
- Remote Central (Samsung-Codesätze): [Original](https://files.remotecentral.com/browser/type-1/television/samsung/list-index.html) · [Snapshot 22.03.2016](http://web.archive.org/web/20160322152105/http://files.remotecentral.com:80/browser/type-1/television/samsung/list-index.html)
  - https://files.remotecentral.com/browser/type-1/television/samsung/list-index.html
  - http://web.archive.org/web/20160322152105/http://files.remotecentral.com:80/browser/type-1/television/samsung/list-index.html
- Neuen Snapshot anlegen: https://web.archive.org/save (Original-URL eintragen)
- Alle Snapshots einer Seite: `https://web.archive.org/web/*/<url>`

Den Remote-Central-Snapshot gibt es nur von 2016, für neuere Einträge die Originalseite nehmen.
Neue Snapshots: https://web.archive.org/save (URL eintragen).

## Protokoll (laut edaboard)

- Träger ca. 38 kHz (gemessen an der AA59-00581A: 37,0 kHz), Tastverhältnis 1/3
- Start: 4,5 ms Puls, 4,5 ms Pause; Bit 0: 560 µs Puls + 560 µs Pause; Bit 1: 560 µs Puls + 1,69 ms Pause; Stopbit „1“
- 4 Bytes, **niedrigstes Bit zuerst**: Geräte-Byte, Geräte-Byte (Wiederholung), Befehl, Befehl invertiert
- TVs nutzen das Geräte-Byte `0x07`

## Umrechnung für Tasmota

Tasmota (IRremoteESP8266) zeigt die 32 Bits in Senderichtung, deshalb erscheint jedes Byte bit-gespiegelt:
Geräte-Byte `0x07` → `E0`, Befehl `0xE9` → `97`, invertiert `68` → `0xE0E09768`. Das macht `tools/samsung-ir.js` (`code`, `decode`).

## Befehlsbytes (Geräte-Byte 0x07)

„Diskret“ = versteckter Code, nicht auf der normalen Fernbedienung (in der Quelle in Klammern).
„?“ = Funktion in der Quelle unbekannt. **`0x4D` (Universal-Remote-Setup) ist in der Quelle ausdrücklich markiert, nicht blind senden.**
„getestet“ = am UE60J6240 (2015) am 15.12.2026 bestätigt.

| Befehl | Funktion | diskret | Tasmota-Code | Status |
|---|---|---|---|---|
| `0x00` | ? | ja | `0xE0E000FF` |  |
| `0x01` | Source |  | `0xE0E0807F` |  |
| `0x02` | Power (toggle) |  | `0xE0E040BF` |  |
| `0x03` | Sleep timer | ja | `0xE0E0C03F` |  |
| `0x04` | 1 |  | `0xE0E020DF` |  |
| `0x05` | 2 |  | `0xE0E0A05F` |  |
| `0x06` | 3 |  | `0xE0E0609F` |  |
| `0x07` | Volume up |  | `0xE0E0E01F` |  |
| `0x08` | 4 |  | `0xE0E010EF` |  |
| `0x09` | 5 |  | `0xE0E0906F` |  |
| `0x0A` | 6 |  | `0xE0E050AF` |  |
| `0x0B` | Volume down |  | `0xE0E0D02F` |  |
| `0x0C` | 7 |  | `0xE0E030CF` |  |
| `0x0D` | 8 |  | `0xE0E0B04F` |  |
| `0x0E` | 9 |  | `0xE0E0708F` |  |
| `0x0F` | Mute |  | `0xE0E0F00F` |  |
| `0x10` | Channel down |  | `0xE0E008F7` |  |
| `0x11` | 0 |  | `0xE0E08877` |  |
| `0x12` | Channel up |  | `0xE0E048B7` |  |
| `0x13` | Previous channel |  | `0xE0E0C837` |  |
| `0x14` | B green |  | `0xE0E028D7` |  |
| `0x15` | C yellow |  | `0xE0E0A857` |  |
| `0x16` | D blue |  | `0xE0E06897` |  |
| `0x1A` | Menu |  | `0xE0E058A7` |  |
| `0x1B` | TV input | ja | `0xE0E0D827` |  |
| `0x1D` | ? | ja | `0xE0E0B847` |  |
| `0x1F` | Info |  | `0xE0E0F807` |  |
| `0x20` | PIP | ja | `0xE0E004FB` |  |
| `0x23` | ? | ja | `0xE0E0C43B` |  |
| `0x25` | AD/Subtitle |  | `0xE0E0A45B` |  |
| `0x27` | ? | ja | `0xE0E0E41B` |  |
| `0x28` | Picture mode | ja | `0xE0E014EB` |  |
| `0x2B` | Sound mode | ja | `0xE0E0D42B` |  |
| `0x2C` | Teletext/Mix |  | `0xE0E034CB` |  |
| `0x2D` | Exit |  | `0xE0E0B44B` |  |
| `0x32` | ? | ja | `0xE0E04CB3` |  |
| `0x33` | ? | ja | `0xE0E0CC33` |  |
| `0x36` | ? | ja | `0xE0E06C93` |  |
| `0x3B` | ? | ja | `0xE0E0DC23` |  |
| `0x3C` | ? | ja | `0xE0E03CC3` |  |
| `0x3D` | ? | ja | `0xE0E0BC43` |  |
| `0x3E` | Picture size |  | `0xE0E07C83` |  |
| `0x3F` | Support |  | `0xE0E0FC03` |  |
| `0x40` | ? | ja | `0xE0E002FD` |  |
| `0x43` | TV input select | ja | `0xE0E0C23D` |  |
| `0x44` | ? | ja | `0xE0E022DD` |  |
| `0x45` | Rewind |  | `0xE0E0A25D` |  |
| `0x46` | Stop |  | `0xE0E0629D` |  |
| `0x47` | Play |  | `0xE0E0E21D` |  |
| `0x48` | Fast forward |  | `0xE0E012ED` |  |
| `0x49` | Record |  | `0xE0E0926D` |  |
| `0x4A` | Pause |  | `0xE0E052AD` |  |
| `0x4B` | Tools |  | `0xE0E0D22D` |  |
| `0x4D` | Universal remote setup (CAUTION) | ja | `0xE0E0B24D` |  |
| `0x4F` | Guide |  | `0xE0E0F20D` |  |
| `0x50` | ? | ja | `0xE0E00AF5` |  |
| `0x51` | ? | ja | `0xE0E08A75` |  |
| `0x52` | Audio language | ja | `0xE0E04AB5` |  |
| `0x58` | Return |  | `0xE0E01AE5` |  |
| `0x60` | Up |  | `0xE0E006F9` |  |
| `0x61` | Down |  | `0xE0E08679` |  |
| `0x62` | Right |  | `0xE0E046B9` |  |
| `0x65` | Left |  | `0xE0E0A659` |  |
| `0x66` | Twitter | ja | `0xE0E06699` |  |
| `0x68` | Enter |  | `0xE0E016E9` |  |
| `0x6B` | Channel list |  | `0xE0E0D629` |  |
| `0x6C` | A red |  | `0xE0E036C9` |  |
| `0x6E` | ? | ja | `0xE0E07689` |  |
| `0x73` | Search |  | `0xE0E0CE31` |  |
| `0x76` | ? | ja | `0xE0E06E91` |  |
| `0x77` | Energy saving | ja | `0xE0E0EE11` |  |
| `0x79` | Smart |  | `0xE0E09E61` |  |
| `0x7A` | VCR | ja | `0xE0E05EA1` |  |
| `0x7B` | Cable | ja | `0xE0E0DE21` |  |
| `0x7D` | TV | ja | `0xE0E0BE41` |  |
| `0x7E` | DVD | ja | `0xE0E07E81` |  |
| `0x7F` | STB | ja | `0xE0E0FE01` |  |
| `0x84` | EXT | ja | `0xE0E021DE` |  |
| `0x86` | Component | ja | `0xE0E0619E` |  |
| `0x87` | Clock set | ja | `0xE0E0E11E` |  |
| `0x8B` | HDMI (cycle) |  | `0xE0E0D12E` |  |
| `0x8C` | Smart Hub social TV | ja | `0xE0E031CE` |  |
| `0x8D` | ? | ja | `0xE0E0B14E` |  |
| `0x8F` | ? | ja | `0xE0E0F10E` |  |
| `0x93` | Smart Hub | ja | `0xE0E0C936` |  |
| `0x98` | Power off | ja | `0xE0E019E6` | getestet |
| `0x99` | Power on | ja | `0xE0E09966` | getestet (nicht in der edaboard-Liste) |
| `0x9F` | 3D |  | `0xE0E0F906` |  |
| `0xBD` | Picture mode dynamic | ja | `0xE0E0BD42` |  |
| `0xBE` | HDMI 2 | ja | `0xE0E07D82` | getestet |
| `0xC0` | ? | ja | `0xE0E003FC` |  |
| `0xC2` | HDMI 3 | ja | `0xE0E043BC` |  |
| `0xC5` | HDMI 4 | ja | `0xE0E0A35C` |  |
| `0xC6` | Family story |  | `0xE0E0639C` |  |
| `0xC8` | ? | ja | `0xE0E013EC` |  |
| `0xC9` | ? | ja | `0xE0E0936C` |  |
| `0xCA` | ? | ja | `0xE0E053AC` |  |
| `0xCC` | ? | ja | `0xE0E033CC` |  |
| `0xD1` | Bluetooth pairing | ja | `0xE0E08B74` |  |
| `0xDE` | Picture mode movie | ja | `0xE0E07B84` |  |
| `0xDF` | Picture mode standard | ja | `0xE0E0FB04` |  |
| `0xE3` | Picture size 4:3 | ja | `0xE0E0C738` |  |
| `0xE4` | Picture size 16:9 | ja | `0xE0E027D8` |  |
| `0xE9` | HDMI 1 | ja | `0xE0E09768` | getestet |
| `0xEC` | AV input select | ja | `0xE0E037C8` |  |
