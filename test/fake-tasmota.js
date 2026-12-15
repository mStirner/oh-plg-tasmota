// Fake Tasmota (HTTP /cm?cmnd=…): 2 relays, dimmer, AM2301 + ENERGY sensors, optional IR build & web password

const http = require("http");

class FakeTasmota {

    constructor({ ir = true, password = null, topic = "tasmota_ABCDEF", mac = "AA:BB:CC:AB:CD:EF" } = {}) {
        this.ir = ir;
        this.password = password;
        this.topic = topic;
        this.mac = mac;
        this.power = { POWER1: "OFF", POWER2: "ON" };
        this.dimmer = 40;
        this.sensor = { AM2301: { Temperature: 21.3, Humidity: 45.2, DewPoint: 8.8 }, ENERGY: { Power: 12, Today: 0.35 }, TempUnit: "C" };
        this.received = [];
        this.irSent = [];
        this.offline = false;
        this.server = http.createServer((req, res) => this.handle(req, res));
    }

    listen() {
        return new Promise((resolve) => this.server.listen(0, "127.0.0.1", () => {
            this.port = this.server.address().port;
            resolve(this);
        }));
    }

    close() {
        return new Promise((resolve) => this.server.close(() => resolve()));
    }

    sts() {
        return { Time: "2026-12-15T09:00:00", Uptime: "0T01:00:00", ...this.power, Dimmer: this.dimmer, Wifi: { RSSI: 76, Signal: -62 } };
    }

    sns() {
        return { Time: "2026-12-15T09:00:00", ...JSON.parse(JSON.stringify(this.sensor)) };
    }

    handle(req, res) {

        let url = new URL(req.url, "http://tasmota");
        let json = (obj, status = 200) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(obj));
        };

        if (this.offline) {
            return req.socket.destroy();
        }

        if (url.pathname !== "/cm") {
            res.writeHead(404);
            return res.end();
        }

        if (this.password && url.searchParams.get("password") !== this.password) {
            return json({ WARNING: "Need user=<username>&password=<password>" });
        }

        let line = url.searchParams.get("cmnd") || "";
        this.received.push(line);

        let [name, ...rest] = line.split(" ");
        let arg = rest.join(" ");
        let lower = name.toLowerCase();
        let m = null;

        if (lower === "status" && arg === "0") {
            return json({
                Status: { Module: 18, DeviceName: "IR Wohnzimmer", FriendlyName: ["IR Wohnzimmer"], Topic: this.topic },
                StatusFWR: { Version: this.ir ? "14.3.0(release-tasmota-ir)" : "14.3.0(release-tasmota)" },
                StatusNET: { Hostname: "ir-wohnzimmer", IPAddress: "10.5.0.1", Mac: this.mac },
                StatusMQT: { MqttHost: "10.0.0.2", MqttPort: 1883 },
                StatusSNS: this.sns(),
                StatusSTS: this.sts()
            });
        }

        if (lower === "status" && arg === "10") {
            return json({ StatusSNS: this.sns() });
        }

        if (lower === "status" && arg === "11") {
            return json({ StatusSTS: this.sts() });
        }

        if ((m = name.match(/^power(\d*)$/i))) {
            let key = `POWER${m[1] || 1}`;
            let a = arg.toUpperCase();
            this.power[key] = a === "TOGGLE" ? (this.power[key] === "ON" ? "OFF" : "ON") : (a === "ON" || a === "1" ? "ON" : "OFF");
            return json({ [key]: this.power[key] });
        }

        if (lower === "dimmer") {
            this.dimmer = Number(arg);
            return json({ POWER1: this.power.POWER1, Dimmer: this.dimmer });
        }

        if (lower === "irsend" && this.ir) {
            if (!arg) {
                return json({ IRSend: "Wrong parameters" });
            }
            let data = JSON.parse(arg);
            if (data.Protocol === "FOOBAR") {
                return json({ IRSend: "Unsupported protocol" });
            }
            this.irSent.push(data);
            return json({ IRSend: "Done" });
        }

        if (lower === "fulltopic") {
            return json({ FullTopic: "%prefix%/%topic%/" });
        }

        if (lower === "prefix2") {
            return json({ Prefix2: "stat" });
        }

        if (lower === "prefix3") {
            return json({ Prefix3: "tele" });
        }

        if (lower === "status" && arg === "8") {
            return json({ StatusSNS: this.sns() });
        }

        json({ Command: "Unknown" });

    }

}

module.exports = { FakeTasmota };
