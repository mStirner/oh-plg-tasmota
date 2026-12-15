// Tests with a fake Tasmota (test/fake-tasmota.js, HTTP /cm) and the real item classes of the backend
// (Device/Interface, Endpoint, State, Command, Vault, MQTT, Labels).
// Components are mocked, no database/connector needed.
//
// OH_BACKEND=/path/to/OpenHaus/backend npm test

const { test, after } = require("node:test");
const assert = require("assert");
const path = require("path");
const net = require("net");
const Module = require("module");
const { EventEmitter } = require("events");

const BACKEND = process.env.OH_BACKEND || path.resolve(__dirname, "../../../backend");


process.env.COMMAND_RESPONSE_TIMEOUT ||= "5000";
process.env.DATABASE_UPDATE_DEBOUNCE_TIMER ||= "15";
Object.assign(process.env, {
    VAULT_MASTER_PASSWORD: process.env.VAULT_MASTER_PASSWORD || "test-master-password",
    VAULT_BLOCK_CIPHER: "aes-256-cbc",
    VAULT_AUTH_TAG_BYTE_LEN: "16",
    VAULT_IV_BYTE_LEN: "16",
    VAULT_KEY_BYTE_LEN: "32",
    VAULT_SALT_BYTE_LEN: "16"
});

const req = (file) => require(path.join(BACKEND, file));

const Item = req("system/component/class.item.js");
const Device = req("components/devices/class.device.js");
const Interface = req("components/devices/class.interface.js");
const Endpoint = req("components/endpoints/class.endpoint.js");
const Command = req("components/endpoints/class.command.js");
const Vault = req("components/vault/class.vault.js");
const encrypt = req("components/vault/encrypt.js");

const MQTT = req("components/mqtt/class.mqtt.js");

const { FakeTasmota } = require("./fake-tasmota.js");
const plugin = require("../index.js");
const M = require("../lib/model.js");

plugin.TIMING.POLL = 150;
plugin.TIMING.POLL_MQTT = 150;

const LOG = [];
const logger = ["trace", "verbose", "debug", "info", "warn", "error"].reduce((obj, level) => {
    obj[level] = (...args) => {
        let msg = args.map((a) => a instanceof Error ? a.message : (typeof a === "object" ? JSON.stringify(a) : a)).join(" ");
        LOG.push([level, msg]);
        if (process.env.VERBOSE === "1" || level === "error") {
            console.log(`  [${level}] ${msg}`);
        }
    };
    return obj;
}, {});

// bridge -> fake TV (every port of a host to the same server), like the connector
const PORTS = new Map();

Interface.prototype.bridge = function () {
    let sock = net.connect(PORTS.get(this.settings.host) || 1, "127.0.0.1");
    sock.on("error", () => { });
    return sock;
};

function component(name, Cls) {

    const events = new EventEmitter();
    const items = [];
    const updates = [];

    if (Cls) {
        Object.defineProperty(Cls, "scope", {
            value: { logger, events, update: async () => { } },
            configurable: true
        });
    }

    const schema = Cls ? Item.schema().concat(Cls.schema()) : null;

    const matches = (filter, target) => {
        let found = false;
        let loop = (filter, target) => {
            for (let key in filter) {
                if (key === "labels" && Array.isArray(filter[key]) && Array.isArray(target[key])) {
                    found = filter[key].every((label) => target[key]?.toString().includes(label));
                    return;
                }
                if (typeof filter[key] === "object") {
                    loop(filter[key], target?.[key]);
                    return;
                }
                if (!target || !Object.hasOwnProperty.call(target, key)) {
                    found = false;
                    return;
                }
                found = filter[key] === target[key];
                if (!found) {
                    return;
                }
            }
        };
        loop(filter, target);
        return found;
    };

    // like the backend: Proxy whose get trap runs a RegExp on the property (throws on Symbols)
    const proxied = new Proxy(items, {
        get: (target, prop) => {
            new RegExp(/^\d+$/).test(prop);
            return target[prop];
        }
    });

    return {
        name,
        items: proxied,
        events,
        updates,
        async add(data) {

            let item = data;

            if (schema) {
                let { error, value } = schema.validate(data);
                if (error) {
                    throw new Error(`[${name}] ${error.message}`);
                }
                item = new Cls(value);
            }

            items.push(item);
            events.emit("add", item);

            return item;

        },
        async update(_id, data) {

            let item = items.find((i) => i._id === _id);

            updates.push({ _id, data: JSON.parse(JSON.stringify(data)) });

            if (data.labels && Cls) {
                let { value } = schema.validate({ ...JSON.parse(JSON.stringify(item)), labels: data.labels });
                item.labels = new Cls(value).labels;
            }

            ["name", "meta", "enabled", "icon"].forEach((key) => {
                if (data[key] !== undefined) {
                    item[key] = data[key];
                }
            });

            // like _merge in the backend: interface instances stay, settings are merged
            (data.interfaces || []).forEach((iface, i) => {
                if (item.interfaces?.[i]) {
                    Object.assign(item.interfaces[i].settings, iface.settings || {});
                }
            });

            events.emit("update", item);
            return item;

        },
        async remove(_id) {
            let index = items.findIndex((i) => i._id === _id);
            let [item] = items.splice(index, 1);
            events.emit("remove", item);
            return item;
        },
        found(filter, cb, nothing) {
            let matched = false;
            items.forEach((item) => {
                if (matches(filter, item)) {
                    matched = true;
                    cb(item);
                }
            });
            if (!matched && nothing instanceof Function) {
                process.nextTick(() => nothing(filter));
            }
            let listener = (item) => matches(filter, item) && cb(item);
            events.on("add", listener);
            return () => events.off("add", listener);
        }
    };

}

const C_DEVICES = component("devices", Device);
const C_ENDPOINTS = component("endpoints", Endpoint);
const C_VAULT = component("vault", Vault);
const C_MQTT = component("mqtt", MQTT);

Object.defineProperty(Command, "scope", {
    value: { logger, events: C_ENDPOINTS.events },
    configurable: true
});

// broker: deliver a message like components/mqtt/message-handler.js (prefix match on topic/base)
const publish = (topic, payload) => {
    C_MQTT.items.forEach((item) => {
        let base = typeof item.base === "string" ? item.base : item.topic;
        if (topic === base || topic.startsWith(base)) {
            item._subscriber.forEach((cb) => cb(Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)), { topic }));
        }
    });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 4000, msg = "condition") {
    let start = Date.now();
    while (Date.now() - start < timeout) {
        try {
            if (await fn()) {
                return;
            }
        } catch (err) {
            // retry
        }
        await sleep(15);
    }
    throw new Error(`Timeout waiting for ${msg}`);
}

const trigger = (endpoint, alias, params = {}) => new Promise((resolve) => {
    let cmd = endpoint.commands.find((c) => c.alias === alias);
    assert.ok(cmd, `command ${alias}`);
    cmd.trigger(Object.entries(params).map(([key, value]) => ({ key, value })), (err, ok) => resolve({ err, ok }));
});

const value = (endpoint, alias) => endpoint?.states.find((s) => s.alias === alias)?.value;

let fake = null;
let device = null;
let endpoint = null;

after(async () => {
    await fake?.close();
    setTimeout(() => process.exit(0), 50).unref();
});


test("model: sensors flattened, presets from labels", () => {

    assert.deepStrictEqual(M.sensorValues({ Time: "x", AM2301: { Temperature: 21.3 }, ENERGY: { Power: [10, 20] }, TempUnit: "C" }), {
        AM2301_TEMPERATURE: 21.3,
        ENERGY_POWER_1: 10,
        ENERGY_POWER_2: 20
    });

    assert.deepStrictEqual(M.presets({ labels: ["tasmota=true", "ir=TV an|samsung|32|0xE0E09966", "ir=kaputt|NEC", "ir=Volume 0|SAMSUNG|32|0xE0E0D02F|50"] }), [
        { name: "TV an", protocol: "SAMSUNG", bits: 32, data: "0xE0E09966", repeat: 0 },
        { name: "Volume 0", protocol: "SAMSUNG", bits: 32, data: "0xE0E0D02F", repeat: 50 }
    ]);

    assert.deepStrictEqual(M.status({ POWER: "ON", Dimmer: 5, Shutter1: { Position: 30 } }), { POWER: true, DIMMER: 5, SHUTTER1_POSITION: 30 });

});

test("install: dummy device, vault, no requests", async () => {

    fake = await new FakeTasmota().listen();
    PORTS.set("10.5.0.1", fake.port);

    await new Promise((resolve) => plugin({}, logger, (intents, cb) => {
        assert.deepStrictEqual(intents, ["devices", "endpoints", "vault", "mqtt"]);
        cb({}, [C_DEVICES, C_ENDPOINTS, C_VAULT, C_MQTT]);
        resolve();
    }));

    await waitFor(() => (device = C_DEVICES.items.find((d) => d.labels.value("tasmota") === "true")), 2000, "device");
    assert.strictEqual(device.interfaces[0].settings.host, plugin.DUMMY);
    await waitFor(() => C_VAULT.items.some((v) => v.labels.value("device") === device._id), 2000, "vault");
    await sleep(200);
    assert.deepStrictEqual(fake.received, []);
    assert.ok(!C_ENDPOINTS.items.some((e) => e.device === device._id));

});

test("IP set: Status 0 -> endpoint with relays, dimmer, sensors, IR, MQTT topics", async () => {

    await C_DEVICES.update(device._id, {
        interfaces: [{ settings: { host: "10.5.0.1" } }]
    });

    await waitFor(() => (endpoint = C_ENDPOINTS.items.find((e) => e.device === device._id)), 3000, "endpoint");

    let aliases = endpoint.states.map((s) => s.alias);
    ["ONLINE", "POWER1", "POWER2", "DIMMER", "AM2301_TEMPERATURE", "AM2301_HUMIDITY", "ENERGY_POWER", "RSSI", "IR_RECEIVED"].forEach((a) => {
        assert.ok(aliases.includes(a), `state ${a}`);
    });

    let cmds = endpoint.commands.map((c) => c.alias);
    ["POWER1_ON", "POWER2_TOGGLE", "DIMMER", "IR_SEND", "IR_RAW", "COMMAND"].forEach((a) => assert.ok(cmds.includes(a), `command ${a}`));

    await waitFor(() => value(endpoint, "ONLINE") === true && value(endpoint, "AM2301_TEMPERATURE") === 21.3, 2000, "values");
    assert.strictEqual(value(endpoint, "POWER1"), false);
    assert.strictEqual(value(endpoint, "POWER2"), true);
    assert.strictEqual(value(endpoint, "DIMMER"), 40);

    // mqtt items: tele/<topic>, stat/<topic>, tasmota/discovery
    await waitFor(() => ["tele/tasmota_ABCDEF", "stat/tasmota_ABCDEF", "tasmota/discovery"].every((t) => C_MQTT.items.some((i) => i.topic === t)), 2000, "mqtt items");

});

test("commands: relays, dimmer, raw command; answer updates states", async () => {

    let { err } = await trigger(endpoint, "POWER1_ON");
    assert.ifError(err);
    assert.strictEqual(fake.power.POWER1, "ON");
    assert.strictEqual(value(endpoint, "POWER1"), true);

    ({ err } = await trigger(endpoint, "POWER2_TOGGLE"));
    assert.ifError(err);
    assert.strictEqual(value(endpoint, "POWER2"), false);

    ({ err } = await trigger(endpoint, "DIMMER", { dimmer: 75 }));
    assert.ifError(err);
    assert.strictEqual(fake.dimmer, 75);
    assert.strictEqual(value(endpoint, "DIMMER"), 75);

    ({ err } = await trigger(endpoint, "COMMAND", { command: "Status 8" }));
    assert.ifError(err);

    ({ err } = await trigger(endpoint, "COMMAND", { command: "Foobar 1" }));
    assert.strictEqual(err?.code, "EUNKNOWN");

});

test("IR: send, raw, errors, presets from labels (Samsung TV on)", async () => {

    let { err } = await trigger(endpoint, "IR_SEND", { protocol: "SAMSUNG", bits: 32, data: "0xE0E040BF" });
    assert.ifError(err);
    assert.deepStrictEqual(fake.irSent.at(-1), { Protocol: "SAMSUNG", Bits: 32, Data: "0xE0E040BF" });

    ({ err } = await trigger(endpoint, "IR_RAW", { json: "{\"Protocol\":\"NEC\",\"Bits\":32,\"Data\":\"0x20DF10EF\",\"Repeat\":1}" }));
    assert.ifError(err);
    assert.strictEqual(fake.irSent.at(-1).Repeat, 1);

    ({ err } = await trigger(endpoint, "IR_SEND", { protocol: "FOOBAR", bits: 32, data: "0x1" }));
    assert.strictEqual(err?.code, "EIR");

    ({ err } = await trigger(endpoint, "IR_RAW", { json: "{kaputt" }));
    assert.strictEqual(err?.code, "EINVALID");

    // presets: new labels -> reconnect -> commands added to the existing endpoint
    let raw = ["tasmota=true", "tasmota-mac=AABBCCABCDEF", "ir=TV an|SAMSUNG|32|0xE0E09966", "ir=TV aus|SAMSUNG|32|0xE0E019E6", "ir=Volume 0|SAMSUNG|32|0xE0E0D02F|50"];
    let fresh = new Device({ ...JSON.parse(JSON.stringify(device)), labels: raw });
    device.labels.splice(0, device.labels.length, ...fresh.labels);
    C_DEVICES.events.emit("update", device);

    await waitFor(() => endpoint.commands.some((c) => c.alias === "IR_TV_AN") && endpoint.commands.some((c) => c.alias === "IR_TV_AUS"), 3000, "preset commands");

    ({ err } = await trigger(endpoint, "IR_TV_AN"));
    assert.ifError(err);
    assert.deepStrictEqual(fake.irSent.at(-1), { Protocol: "SAMSUNG", Bits: 32, Data: "0xE0E09966" });

    // repeat: answered right away, sent with "Repeat"
    ({ err } = await trigger(endpoint, "IR_VOLUME_0"));
    assert.ifError(err);
    await waitFor(() => fake.irSent.at(-1)?.Repeat === 50, 2000, "repeat sent");
    assert.strictEqual(fake.irSent.at(-1).Data, "0xE0E0D02F");

    ({ err } = await trigger(endpoint, "IR_SEND", { protocol: "SAMSUNG", bits: 32, data: "0xE0E0D02F", repeat: 3 }));
    assert.ifError(err);
    assert.strictEqual(fake.irSent.at(-1).Repeat, 3);

});

test("MQTT: tele STATE/SENSOR/LWT, stat RESULT with IrReceived, stat POWER", async () => {

    publish("tele/tasmota_ABCDEF/STATE", { POWER1: "OFF", POWER2: "ON", Dimmer: 10 });
    await waitFor(() => value(endpoint, "DIMMER") === 10 && value(endpoint, "POWER1") === false, 2000, "STATE");

    publish("tele/tasmota_ABCDEF/SENSOR", { Time: "x", AM2301: { Temperature: 22.9, Humidity: 50 }, TempUnit: "C" });
    await waitFor(() => value(endpoint, "AM2301_TEMPERATURE") === 22.9, 2000, "SENSOR");

    publish("stat/tasmota_ABCDEF/RESULT", { IrReceived: { Protocol: "SAMSUNG", Bits: 32, Data: "0xE0E0D02F" } });
    await waitFor(() => JSON.parse(value(endpoint, "IR_RECEIVED") || "{}").Data === "0xE0E0D02F", 2000, "IrReceived");

    publish("stat/tasmota_ABCDEF/POWER2", "OFF");
    await waitFor(() => value(endpoint, "POWER2") === false, 2000, "stat POWER2");

    // other device with a similar topic: ignored
    publish("tele/tasmota_ABCDEF2/STATE", { Dimmer: 99 });
    await sleep(50);
    assert.strictEqual(value(endpoint, "DIMMER"), 10);

    publish("tele/tasmota_ABCDEF/LWT", "Offline");
    await waitFor(() => value(endpoint, "ONLINE") === false, 2000, "LWT offline");
    publish("tele/tasmota_ABCDEF/LWT", "Online");
    await waitFor(() => value(endpoint, "ONLINE") === true, 2000, "LWT online");

});

test("new sensor later (polling): state added", async () => {

    fake.sensor.BH1750 = { Illuminance: 321 };
    await waitFor(() => value(endpoint, "BH1750_ILLUMINANCE") === 321, 3000, "new sensor state");

});

test("offline: ONLINE false, back: true", async () => {

    fake.offline = true;
    await waitFor(() => value(endpoint, "ONLINE") === false, 3000, "offline");
    fake.offline = false;
    await waitFor(() => value(endpoint, "ONLINE") === true, 3000, "online");

});

test("web password: warning, vault secret -> works", async () => {

    fake.password = "geheim";
    let { err } = await trigger(endpoint, "POWER1_TOGGLE");
    assert.strictEqual(err?.code, "EAUTH");

    let vault = C_VAULT.items.find((v) => v.labels.value("device") === device._id);
    vault.secrets.find((s) => s.key === "PASSWORD").value = encrypt("geheim");
    await C_VAULT.update(vault._id, {});

    ({ err } = await trigger(endpoint, "POWER1_TOGGLE"));
    assert.ifError(err);
    fake.password = null;

});

test("MQTT discovery: new device added, known one not", async () => {

    let count = C_DEVICES.items.length;

    publish("tasmota/discovery/AABBCCABCDEF/config", { ip: "10.5.0.1", dn: "IR Wohnzimmer", mac: "AABBCCABCDEF", t: "tasmota_ABCDEF" });
    await sleep(100);
    assert.strictEqual(C_DEVICES.items.length, count);

    publish("tasmota/discovery/112233445566/config", { ip: "10.5.0.9", dn: "Steckdose Flur", mac: "112233445566", md: "Sonoff S26", t: "tasmota_445566" });
    await waitFor(() => C_DEVICES.items.some((d) => d.name === "Steckdose Flur"), 2000, "discovered device");

    let added = C_DEVICES.items.find((d) => d.name === "Steckdose Flur");
    assert.strictEqual(added.interfaces[0].settings.host, "10.5.0.9");
    assert.strictEqual(added.labels.value("tasmota-mac"), "112233445566");

});

test("disabled: no polling, commands rejected", async () => {

    await C_DEVICES.update(device._id, { enabled: false });
    await sleep(50);
    let n = fake.received.length;
    await sleep(400);
    assert.ok(fake.received.length - n <= 2, "no polling");

    let { err } = await trigger(endpoint, "POWER1_ON");
    assert.strictEqual(err?.code, "EDISABLED");

    await C_DEVICES.update(device._id, { enabled: true });
    let res = await trigger(endpoint, "POWER1_ON");
    assert.ifError(res.err);

});
