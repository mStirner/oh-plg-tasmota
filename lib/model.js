// What a Tasmota device can do (from "Status 0") -> endpoint states & commands, and values from
// StatusSTS / StatusSNS / RESULT / tele STATE & SENSOR -> { ALIAS: value }

const ICON = "fa-solid fa-microchip";

// sensor keys that are no values
const SKIP = ["Time", "TempUnit", "PressureUnit", "SpeedUnit", "Epoch", "Uptime", "UptimeSec"];

const NUMBER = { min: -1e9, max: 1e9 };

// common IRremoteESP8266 protocols for the dropdown (IRsend accepts every protocol name of the build)
const IR_PROTOCOLS = [
    "NEC", "SAMSUNG", "SAMSUNG36", "SONY", "RC5", "RC6", "PANASONIC", "LG", "LG2", "JVC", "SHARP",
    "SANYO", "DENON", "SYMPHONY", "MITSUBISHI", "WHYNTER", "COOLIX", "PIONEER", "EPSON", "TOSHIBA_AC"
];

const alias = (...parts) => parts.join("_").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();


/**
 * Flatten StatusSNS / tele SENSOR
 * { AM2301: { Temperature: 21.3 }, ENERGY: { Power: [10, 20] } } -> { AM2301_TEMPERATURE: 21.3, ENERGY_POWER_1: 10, ... }
 * @returns {Object} alias -> { name, value }
 */
function sensors(sns, prefix = []) {

    let out = {};

    Object.entries(sns || {}).forEach(([key, value]) => {

        if (prefix.length === 0 && SKIP.includes(key)) {
            return;
        }

        let path = [...prefix, key];

        if (Array.isArray(value)) {
            value.forEach((v, i) => {
                if (v !== null && typeof v === "object") {
                    Object.assign(out, sensors(v, [...path, String(i + 1)]));
                } else {
                    out[alias(...path, i + 1)] = { name: `${path.join(" ")} ${i + 1}`, value: v };
                }
            });
        } else if (value !== null && typeof value === "object") {
            Object.assign(out, sensors(value, path));
        } else {
            out[alias(...path)] = { name: path.join(" "), value };
        }

    });

    return out;

}

const powerKeys = (sts) => Object.keys(sts || {}).filter((key) => /^POWER\d*$/.test(key)).sort((a, b) => {
    return Number(a.slice(5) || 0) - Number(b.slice(5) || 0);
});

const shutters = (sns) => Object.keys(sns || {}).map((key) => key.match(/^Shutter(\d+)$/)?.[1]).filter(Boolean).map(Number);


/**
 * Values from StatusSTS, tele/STATE, RESULT (same keys)
 */
function status(sts) {

    let out = {};

    powerKeys(sts).forEach((key) => {
        out[key] = String(sts[key]).toUpperCase() === "ON";
    });

    if (typeof sts?.Dimmer === "number") {
        out.DIMMER = sts.Dimmer;
    }

    if (typeof sts?.CT === "number") {
        out.CT = sts.CT;
    }

    if (typeof sts?.Color === "string") {
        out.COLOR = sts.Color;
    }

    if (typeof sts?.HSBColor === "string") {
        out.HSBCOLOR = sts.HSBColor;
    }

    if (typeof sts?.Wifi?.RSSI === "number") {
        out.RSSI = sts.Wifi.RSSI;
    }

    // shutter commands answer with { Shutter1: { Position, Direction, ... } }
    Object.entries(sts || {}).forEach(([key, value]) => {
        let n = key.match(/^Shutter(\d+)$/)?.[1];
        if (n && typeof value?.Position === "number") {
            out[`SHUTTER${n}_POSITION`] = value.Position;
        }
    });

    return out;

}

/**
 * Values from StatusSNS / tele/SENSOR
 */
function sensorValues(sns) {
    return Object.entries(sensors(sns)).reduce((obj, [key, { value }]) => {
        obj[key] = value;
        return obj;
    }, {});
}


/**
 * Model from "Status 0" (+ IR probe)
 */
function model(status0, { ir = false } = {}) {

    let sts = status0.StatusSTS || {};
    let sns = status0.StatusSNS || {};

    return {
        name: status0.Status?.DeviceName || status0.Status?.FriendlyName?.[0] || "Tasmota",
        topic: status0.Status?.Topic || null,
        mac: String(status0.StatusNET?.Mac || "").replace(/:/g, "").toUpperCase() || null,
        version: status0.StatusFWR?.Version || null,
        mqttHost: status0.StatusMQT?.MqttHost || null,
        relays: powerKeys(sts),
        dimmer: typeof sts.Dimmer === "number",
        ct: typeof sts.CT === "number",
        color: typeof sts.Color === "string",
        hsb: typeof sts.HSBColor === "string",
        rssi: typeof sts.Wifi?.RSSI === "number",
        shutters: shutters(sns),
        sensors: sensors(sns),
        ir
    };

}


/**
 * IR presets from device labels: "ir=TV an|SAMSUNG|32|0xE0E09966"
 */
function presets(device) {
    return Array.from(device?.labels || []).map((label) => {
        // Label instance { key, value } or "key=value"
        return typeof label === "string" ? label : `${label?.key}=${label?.value}`;
    }).filter((label) => {
        return label.startsWith("ir=");
    }).map((label) => {
        // optional 5th field: repeat (e.g. hold "volume down" long enough to reach 0)
        let [name, protocol, bits, data, repeat] = label.slice(3).split("|").map((s) => s.trim());
        return { name, protocol: String(protocol || "").toUpperCase(), bits: Number(bits), data, repeat: Math.max(0, Math.round(Number(repeat) || 0)) };
    }).filter(({ name, protocol, bits, data }) => name && protocol && bits > 0 && data);
}


/**
 * States & commands of the endpoint
 */
function definition(device, m) {

    let iface = device.interfaces[0]._id;
    let cmd = (alias, name, icon, params = []) => ({ alias, name, icon, interface: iface, params });

    let states = [{
        name: "Online",
        alias: "ONLINE",
        type: "boolean"
    }];

    let commands = [];

    m.relays.forEach((key) => {

        let label = key === "POWER" ? "Power" : `Power ${key.slice(5)}`;

        states.push({ name: label, alias: key, type: "boolean" });

        commands.push(
            cmd(`${key}_ON`, `${label} on`, "fa-solid fa-power-off"),
            cmd(`${key}_OFF`, `${label} off`, "fa-solid fa-power-off"),
            cmd(`${key}_TOGGLE`, `${label} toggle`, "fa-solid fa-toggle-on")
        );

    });

    if (m.dimmer) {
        states.push({ name: "Dimmer", alias: "DIMMER", type: "number", min: 0, max: 100 });
        commands.push(cmd("DIMMER", "Dimmer", "fa-solid fa-sun", [{ key: "dimmer", type: "number", min: 0, max: 100 }]));
    }

    if (m.ct) {
        states.push({ name: "Color temperature", alias: "CT", type: "number", min: 153, max: 500 });
        commands.push(cmd("CT", "Color temperature", "fa-solid fa-temperature-half", [{ key: "ct", type: "number", min: 153, max: 500 }]));
    }

    if (m.color) {
        states.push({ name: "Color", alias: "COLOR", type: "string" });
        commands.push(cmd("COLOR", "Color", "fa-solid fa-palette", [{ key: "color", type: "string" }]));
    }

    if (m.hsb) {
        states.push({ name: "HSB color", alias: "HSBCOLOR", type: "string" });
    }

    m.shutters.forEach((n) => {
        states.push({ name: `Shutter ${n} position`, alias: `SHUTTER${n}_POSITION`, type: "number", min: 0, max: 100 });
        commands.push(
            cmd(`SHUTTER${n}_OPEN`, `Shutter ${n} open`, "fa-solid fa-arrow-up"),
            cmd(`SHUTTER${n}_CLOSE`, `Shutter ${n} close`, "fa-solid fa-arrow-down"),
            cmd(`SHUTTER${n}_STOP`, `Shutter ${n} stop`, "fa-solid fa-stop"),
            cmd(`SHUTTER${n}_POSITION`, `Shutter ${n} position`, "fa-solid fa-arrows-up-down", [{ key: "position", type: "number", min: 0, max: 100 }])
        );
    });

    Object.entries(m.sensors).forEach(([key, { name, value }]) => {
        if (key.startsWith("SHUTTER")) {
            return;
        }
        let type = typeof value === "number" ? "number" : (typeof value === "boolean" ? "boolean" : "string");
        states.push({ name, alias: key, type, ...(type === "number" ? NUMBER : {}) });
    });

    if (m.rssi) {
        states.push({ name: "WiFi signal (%)", alias: "RSSI", type: "number", min: 0, max: 100 });
    }

    if (m.ir) {

        states.push({ name: "IR received", alias: "IR_RECEIVED", type: "string" });

        commands.push(cmd("IR_SEND", "IR send", "fa-solid fa-tower-broadcast", [{
            key: "protocol",
            type: "string",
            enum: IR_PROTOCOLS.map((p) => ({ name: p, value: p }))
        }, {
            key: "bits",
            type: "number",
            min: 1,
            max: 128
        }, {
            key: "data",
            type: "string"
        }, {
            key: "repeat",
            type: "number",
            min: 0,
            max: 100
        }]));

        commands.push(cmd("IR_RAW", "IR send (JSON)", "fa-solid fa-code", [{ key: "json", type: "string" }]));

        presets(device).forEach(({ name }) => {
            commands.push(cmd(alias("IR", name), name, "fa-solid fa-tower-broadcast"));
        });

    }

    commands.push(cmd("COMMAND", "Tasmota command", "fa-solid fa-terminal", [{ key: "command", type: "string" }]));

    return { states, commands };

}


function endpoint(device, m) {
    return {
        name: device.name,
        device: device._id,
        icon: device.icon || ICON,
        labels: ["tasmota=true"],
        ...definition(device, m)
    };
}


module.exports = {
    ICON,
    IR_PROTOCOLS,
    alias,
    sensors,
    sensorValues,
    status,
    model,
    presets,
    definition,
    endpoint
};
