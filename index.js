// Tasmota: relays, lights, shutters, sensors, IR send/receive
// - HTTP (/cm?cmnd=…) for commands & polling, works without MQTT
// - MQTT (optional): live states (tele/STATE, tele/SENSOR, tele/LWT, stat/RESULT), received IR codes, discovery

const { randomBytes } = require("crypto");

const { cmnd } = require("./lib/tasmota.js");
const M = require("./lib/model.js");


function label(item, key) {
    return item?.labels?.value?.(key) ?? null;
}

const error = (message, code) => Object.assign(new Error(message), { code });

const TIMING = {
    // polling of Status 10/11 without MQTT
    POLL: 30000,
    // polling when MQTT delivers states
    POLL_MQTT: 300000,
    // MQTT counts as "live" when a message came within this time
    MQTT_LIVE: 600000
};

// placeholder on install, replace with the IP of the Tasmota device
const DUMMY = "127.5.5.1";


module.exports = (info, logger, init) => {
    return init([
        "devices",
        "endpoints",
        "vault",
        "mqtt"
    ], (scope, [
        C_DEVICES,
        C_ENDPOINTS,
        C_VAULT,
        C_MQTT
    ]) => {

        // device _id -> entry
        const devices = new Map();

        // mqtt base topic -> Set(handler), one subscriber per mqtt item
        const routes = new Map();


        // --- vault (web password) ------------------------------------------

        const vaultOf = (device) => C_VAULT.items.find((item) => {
            return label(item, "tasmota") === "true" && label(item, "device") === device._id;
        });

        const ensureVault = async (device) => {

            if (vaultOf(device)) {
                return;
            }

            await C_VAULT.add({
                name: `${device.name} (Tasmota)`,
                description: "Web password of the Tasmota device (WebPassword), leave empty if not set",
                labels: ["tasmota=true", `device=${device._id}`],
                secrets: [{
                    name: "Web password",
                    key: "PASSWORD",
                    description: "WebPassword of the device (user admin)"
                }]
            });

        };

        const password = (device) => {

            let secret = vaultOf(device)?.secrets?.find((secret) => secret.key === "PASSWORD");

            if (!secret?.value) {
                return null;
            }

            try {
                return secret.decrypt() || null;
            } catch (err) {
                return null;
            }

        };


        // --- states --------------------------------------------------------

        const setState = (entry, alias, value) => {

            let state = entry.endpoint?.states.find((state) => state.alias === alias);

            if (!state || value === undefined) {
                return false;
            }

            if (state.type === "boolean" && typeof value === "string") {
                value = ["ON", "TRUE", "ONLINE", "1"].includes(value.toUpperCase());
            }

            if (state.type === "string" && value !== null && typeof value !== "string") {
                value = typeof value === "object" ? JSON.stringify(value) : String(value);
            }

            if (state.value !== value) {
                state.value = value;
            }

            return true;

        };

        const apply = (entry, values) => {

            let unknown = Object.entries(values).filter(([alias, value]) => {
                return !setState(entry, alias, value) && value !== null;
            });

            // new sensor (e.g. connected later): add states
            if (unknown.length > 0 && entry.endpoint && !entry.ensuring) {
                let sensors = unknown.filter(([alias]) => !entry.endpoint.states.some((s) => s.alias === alias));
                if (sensors.length > 0 && entry.model) {
                    entry.model.sensors = {
                        ...entry.model.sensors,
                        ...Object.fromEntries(sensors.map(([alias, value]) => [alias, { name: alias.replace(/_/g, " "), value }]))
                    };
                    ensure(entry).then(() => apply(entry, Object.fromEntries(sensors))).catch((err) => {
                        logger.debug(`Could not add states to "${entry.device.name}": ${err.message}`);
                    });
                }
            }

        };

        const online = (entry, value) => {
            entry.online = value;
            setState(entry, "ONLINE", value);
        };


        // --- endpoint ------------------------------------------------------

        const persistTimers = new Map();

        const persist = (item) => {
            clearTimeout(persistTimers.get(item._id));
            persistTimers.set(item._id, setTimeout(() => {
                persistTimers.delete(item._id);
                C_ENDPOINTS.update(item._id, {
                    states: JSON.parse(JSON.stringify(item.states))
                }).catch((err) => {
                    logger.debug(`Could not save states of "${item.name}": ${err.message}`);
                });
            }, 100));
        };

        // existing endpoint: add missing states/commands (classes borrowed from the endpoint, see helper/merge.js)
        const ensure = async (entry) => {

            let item = entry.endpoint;
            let def = M.definition(entry.device, entry.model);

            let State = item.states[0]?.constructor;
            let Command = item.commands[0]?.constructor;
            let added = [];

            entry.ensuring = true;

            try {

                [[def.states, item.states, State], [def.commands, item.commands, Command]].forEach(([wanted, list, Cls]) => {

                    if (typeof Cls?.validate !== "function") {
                        return;
                    }

                    wanted.forEach((obj) => {

                        if (list.some(({ alias }) => alias === obj.alias)) {
                            return;
                        }

                        let { error: err, value } = Cls.validate({ ...obj, _id: randomBytes(12).toString("hex") });

                        if (err) {
                            return logger.warn(`Could not add "${obj.alias}" to "${item.name}": ${err.message}`);
                        }

                        // states: same wiring as in the Endpoint constructor (state event + debounced db update)
                        let instance = Cls === State ? new State(value, () => {
                            C_ENDPOINTS.events.emit("state", JSON.parse(JSON.stringify(instance)));
                            persist(item);
                        }) : new Cls(value);

                        list.push(instance);
                        added.push(obj.alias);

                    });

                });

                if (added.length > 0) {
                    await C_ENDPOINTS.update(item._id, {
                        states: JSON.parse(JSON.stringify(item.states)),
                        commands: JSON.parse(JSON.stringify(item.commands))
                    });
                    logger.info(`Endpoint "${item.name}" updated: ${added.join(", ")}`);
                    handlers(entry);
                }

            } finally {
                entry.ensuring = false;
            }

        };


        // --- commands ------------------------------------------------------

        const lean = (params) => Array.from(params || []).filter(Boolean).reduce((obj, { key, value }) => {
            obj[key] = value;
            return obj;
        }, {});

        const command = (entry, alias, p) => {

            let m = null;

            if ((m = alias.match(/^(POWER\d*)_(ON|OFF|TOGGLE)$/))) {
                return `${m[1]} ${m[2]}`;
            }

            if ((m = alias.match(/^SHUTTER(\d+)_(OPEN|CLOSE|STOP)$/))) {
                return `Shutter${m[2][0]}${m[2].slice(1).toLowerCase()} ${m[1]}`;
            }

            if ((m = alias.match(/^SHUTTER(\d+)_POSITION$/))) {
                return `ShutterPosition${m[1]} ${Math.round(Number(p.position))}`;
            }

            let ir = (protocol, bits, data, repeat = 0) => `IRsend ${JSON.stringify({
                Protocol: String(protocol).toUpperCase(),
                Bits: Number(bits),
                Data: String(data),
                ...(Number(repeat) > 0 ? { Repeat: Math.round(Number(repeat)) } : {})
            })}`;

            switch (alias) {

                case "DIMMER":
                    return `Dimmer ${Math.round(Number(p.dimmer))}`;

                case "CT":
                    return `CT ${Math.round(Number(p.ct))}`;

                case "COLOR":
                    if (!p.color) {
                        throw error("Param \"color\" missing, e.g. FF8800", "EINVALID");
                    }
                    return `Color ${String(p.color).replace(/^#/, "")}`;

                case "IR_SEND":
                    if (!p.protocol || !(Number(p.bits) > 0) || !p.data) {
                        throw error("Params \"protocol\", \"bits\" and \"data\" needed, e.g. SAMSUNG, 32, 0xE0E040BF", "EINVALID");
                    }
                    return ir(p.protocol, p.bits, p.data, p.repeat);

                case "IR_RAW":
                    try {
                        JSON.parse(p.json);
                    } catch (err) {
                        throw error(`Param "json" is no valid JSON: ${err.message}`, "EINVALID");
                    }
                    return `IRsend ${p.json}`;

                case "COMMAND":
                    if (!String(p.command ?? "").trim()) {
                        throw error("Param \"command\" missing, e.g. \"Status 8\"", "EINVALID");
                    }
                    return String(p.command).trim();

            }

            let preset = M.presets(entry.device).find(({ name }) => M.alias("IR", name) === alias);

            if (preset) {
                return ir(preset.protocol, preset.bits, preset.data, preset.repeat);
            }

            throw error(`Unknown command "${alias}"`, "EINVALID");

        };

        const handlers = (entry) => {
            entry.endpoint.commands.forEach((cmd) => {
                cmd.setHandler(async ({ params }, done) => {
                    try {

                        if (entry.device.enabled === false) {
                            throw error(`"${entry.device.name}" is disabled`, "EDISABLED");
                        }

                        let line = command(entry, cmd.alias, lean(params));
                        let repeat = Number(line.match(/"Repeat"\s*:\s*(\d+)/i)?.[1] || 0);

                        let request = cmnd(entry.iface, line, password(entry.device), 4000 + repeat * 150);

                        // IRsend with many repeats takes longer than COMMAND_RESPONSE_TIMEOUT (2 s): answer now, log errors
                        if (repeat > 10) {
                            done(null, true);
                            done = () => { };
                            request.then((result) => {
                                logger.debug(`"${entry.device.name}": ${line} -> ${JSON.stringify(result)}`);
                            }, (err) => {
                                logger.warn(`Command "${cmd.alias}" on "${entry.device.name}" failed: ${err.message}`);
                            });
                            return;
                        }

                        let result = await request;

                        logger.debug(`"${entry.device.name}": ${line} -> ${JSON.stringify(result)}`);

                        let irResult = result?.IRSend ?? result?.IrSend ?? result?.IRsend;

                        if (irResult !== undefined && String(irResult).toLowerCase() !== "done") {
                            throw error(`IRsend: ${typeof irResult === "object" ? JSON.stringify(irResult) : irResult}`, "EIR");
                        }

                        apply(entry, M.status(result));
                        online(entry, true);

                        done(null, true);

                    } catch (err) {

                        logger.warn(`Command "${cmd.alias}" on "${entry.device.name}" failed: ${err.message}`);
                        done(err, false);

                    }
                });
            });
        };


        // --- mqtt ----------------------------------------------------------

        const mqttBase = (item) => typeof item.base === "string" ? item.base : (typeof item.topic === "string" ? item.topic : null);

        // subscribe to everything below <base>/, handler(subtopic, payload)
        const route = async (base, handler) => {

            if (!C_MQTT) {
                return;
            }

            if (!routes.has(base)) {

                let set = new Set();
                routes.set(base, set);

                let item = C_MQTT.items.find((item) => mqttBase(item) === base);

                if (!item) {
                    item = await C_MQTT.add({
                        topic: base,
                        description: "Tasmota plugin"
                    });
                }

                item.subscribe((payload, packet) => {

                    let topic = String(packet?.topic ?? "");

                    if (!topic.startsWith(`${base}/`)) {
                        return;
                    }

                    set.forEach((fn) => {
                        try {
                            fn(topic.slice(base.length + 1), String(payload));
                        } catch (err) {
                            logger.debug(`MQTT ${topic}: ${err.message}`);
                        }
                    });

                });

            }

            routes.get(base).add(handler);

        };

        // topics of a device from FullTopic ("%prefix%/%topic%/") and the prefixes
        const topics = async (entry) => {

            let pw = password(entry.device);
            let [{ FullTopic: full }, { Prefix2: stat }, { Prefix3: tele }] = await Promise.all([
                cmnd(entry.iface, "FullTopic", pw),
                cmnd(entry.iface, "Prefix2", pw),
                cmnd(entry.iface, "Prefix3", pw)
            ]);

            let mac = entry.model.mac || "";
            let build = (prefix) => String(full || "%prefix%/%topic%/")
                .replace("%prefix%", prefix)
                .replace("%topic%", entry.model.topic)
                .replace("%hostname%", entry.hostname || "")
                .replace("%id%", mac.slice(-6))
                .replace(/\/+$/, "");

            return {
                stat: build(stat || "stat"),
                tele: build(tele || "tele")
            };

        };

        const mqtt = async (entry) => {

            if (!C_MQTT || !entry.model.mqttHost || !entry.model.topic || entry.mqtt) {
                return;
            }

            let { stat, tele } = await topics(entry);
            entry.mqtt = { stat, tele, last: 0 };

            let mine = () => devices.get(entry.device._id) === entry;

            await route(tele, (sub, payload) => {

                if (!mine()) {
                    return;
                }

                entry.mqtt.last = Date.now();

                if (sub === "LWT") {
                    return online(entry, payload.trim().toLowerCase() === "online");
                }

                let json = JSON.parse(payload);

                if (sub === "STATE") {
                    online(entry, true);
                    apply(entry, M.status(json));
                } else if (sub === "SENSOR") {
                    apply(entry, M.sensorValues(json));
                } else if (sub === "RESULT" && json.IrReceived) {
                    // SetOption... tele RESULT for IR
                    setState(entry, "IR_RECEIVED", JSON.stringify(json.IrReceived));
                }

            });

            await route(stat, (sub, payload) => {

                if (!mine()) {
                    return;
                }

                entry.mqtt.last = Date.now();

                if (/^POWER\d*$/.test(sub)) {
                    return apply(entry, { [sub]: payload.trim().toUpperCase() === "ON" });
                }

                if (sub === "RESULT") {

                    let json = JSON.parse(payload);

                    if (json.IrReceived) {
                        setState(entry, "IR_RECEIVED", JSON.stringify(json.IrReceived));
                    }

                    apply(entry, M.status(json));

                }

            });

            logger.info(`"${entry.device.name}": MQTT ${tele}/#, ${stat}/#`);

        };

        // tasmota/discovery/<MAC>/config (native discovery, SetOption19 0)
        const discovery = () => route("tasmota/discovery", async (sub, payload) => {

            let [mac, kind] = sub.split("/");

            if (kind !== "config") {
                return;
            }

            let cfg = JSON.parse(payload);
            mac = String(cfg.mac || mac).toUpperCase();

            if (!cfg.ip) {
                return;
            }

            let known = C_DEVICES.items.find((device) => {
                return label(device, "tasmota") === "true" && (
                    label(device, "tasmota-mac") === mac ||
                    device.interfaces?.[0]?.settings?.host === cfg.ip
                );
            });

            if (known) {
                return;
            }

            await C_DEVICES.add({
                name: cfg.dn || cfg.fn?.[0] || cfg.hn || `Tasmota ${mac.slice(-6)}`,
                icon: M.ICON,
                meta: {
                    manufacturer: "Tasmota",
                    model: cfg.md || null
                },
                interfaces: [{
                    type: "ETHERNET",
                    description: "Tasmota HTTP",
                    settings: { socket: "tcp", host: cfg.ip, port: 80 }
                }],
                labels: ["tasmota=true", `tasmota-mac=${mac}`]
            });

            logger.info(`Tasmota device "${cfg.dn || cfg.hn}" (${cfg.ip}) discovered via MQTT and added`);

        }).catch((err) => {
            logger.debug(`MQTT discovery not available: ${err.message}`);
        });


        // --- devices -------------------------------------------------------

        const poll = async (entry) => {

            clearTimeout(entry.timer);

            if (devices.get(entry.device._id) !== entry) {
                return;
            }

            try {

                if (!entry.model) {
                    await connect(entry);
                } else {
                    let pw = password(entry.device);
                    let { StatusSTS: sts } = await cmnd(entry.iface, "Status 11", pw);
                    let { StatusSNS: sns } = await cmnd(entry.iface, "Status 10", pw);
                    online(entry, true);
                    apply(entry, { ...M.status(sts), ...M.sensorValues(sns) });
                }

            } catch (err) {

                if (entry.online !== false) {
                    logger.debug(`"${entry.device.name}": ${err.message}`);
                }

                if (err.code === "EAUTH" && !entry.authWarned) {
                    entry.authWarned = true;
                    logger.warn(`"${entry.device.name}": ${err.message}`);
                }

                online(entry, false);

            }

            if (devices.get(entry.device._id) !== entry) {
                return;
            }

            let live = entry.mqtt && Date.now() - entry.mqtt.last < TIMING.MQTT_LIVE;
            entry.timer = setTimeout(() => poll(entry), live ? TIMING.POLL_MQTT : TIMING.POLL);

        };

        // first contact: Status 0 -> model -> endpoint
        const connect = async (entry) => {

            let pw = password(entry.device);
            let status0 = await cmnd(entry.iface, "Status 0", pw);

            // IR build? an unknown command answers {"Command":"Unknown"}
            let ir = await cmnd(entry.iface, "IRsend", pw).then(() => true, (err) => {
                if (err.code !== "EUNKNOWN") {
                    logger.debug(`"${entry.device.name}": IR probe: ${err.message}`);
                }
                return false;
            });

            entry.model = M.model(status0, { ir });
            entry.hostname = status0.StatusNET?.Hostname || null;

            logger.info(`"${entry.device.name}": Tasmota ${entry.model.version}, ${entry.model.relays.length} relay(s), ${Object.keys(entry.model.sensors).length} sensor value(s)${ir ? ", IR" : ""}`);

            if (entry.model.mac && label(entry.device, "tasmota-mac") !== entry.model.mac) {
                let labels = Array.from(entry.device.labels || []).map((l) => typeof l === "string" ? l : `${l.key}=${l.value}`);
                C_DEVICES.update(entry.device._id, {
                    labels: [...labels.filter((l) => !l.startsWith("tasmota-mac=")), `tasmota-mac=${entry.model.mac}`],
                    ...(entry.device.meta?.manufacturer ? {} : { meta: { ...entry.device.meta, manufacturer: "Tasmota" } })
                }).catch((err) => logger.debug(`Could not label "${entry.device.name}": ${err.message}`));
            }

            await new Promise((resolve) => {
                C_ENDPOINTS.found({
                    device: entry.device._id
                }, (endpoint) => {

                    if (entry.endpoint === endpoint) {
                        return resolve();
                    }

                    entry.endpoint = endpoint;
                    handlers(entry);

                    ensure(entry).catch((err) => {
                        logger.warn(`Could not update endpoint "${endpoint.name}": ${err.message}`);
                    }).finally(resolve);

                }, async () => {
                    try {
                        await C_ENDPOINTS.add(M.endpoint(entry.device, entry.model));
                        logger.info(`Endpoint "${entry.device.name}" added`);
                    } catch (err) {
                        logger.error(err, `Could not add endpoint for "${entry.device.name}"`);
                        resolve();
                    }
                });
            });

            online(entry, true);
            apply(entry, { ...M.status(status0.StatusSTS), ...M.sensorValues(status0.StatusSNS) });

            await mqtt(entry).catch((err) => {
                logger.debug(`"${entry.device.name}": no MQTT (${err.message})`);
            });

        };

        const target = (device) => {
            let { host, port } = device.interfaces?.[0]?.settings || {};
            return `${host}:${port}`;
        };

        const setup = async (device) => {

            if (devices.has(device._id)) {
                return;
            }

            if (device.enabled === false) {
                return logger.debug(`"${device.name}" is disabled`);
            }

            let iface = device.interfaces?.[0];

            if (!iface) {
                return logger.warn(`"${device.name}" has no interface (ETHERNET tcp, port 80)`);
            }

            if (typeof iface.httpAgent !== "function") {
                return logger.warn(`Interface of "${device.name}" is not ready, restart the backend`);
            }

            let entry = {
                device,
                iface,
                target: target(device),
                model: null,
                endpoint: null,
                mqtt: null,
                online: null,
                timer: null,
                ensuring: false,
                authWarned: false,
                presets: JSON.stringify(M.presets(device))
            };

            devices.set(device._id, entry);

            if (!device.icon) {
                C_DEVICES.update(device._id, { icon: M.ICON }).catch(() => { });
            }

            await ensureVault(device).catch((err) => {
                logger.warn(err, `Could not add vault for "${device.name}"`);
            });

            if (iface.settings?.host === DUMMY) {
                return logger.warn(`"${device.name}" uses the dummy IP ${DUMMY}: set the IP of the Tasmota device on its interface`);
            }

            poll(entry);

        };

        const teardown = (device) => {

            let entry = devices.get(device?._id);

            if (entry) {
                clearTimeout(entry.timer);
                devices.delete(device._id);
            }

        };


        C_DEVICES.found({
            labels: [
                "tasmota=true"
            ]
        }, setup, async () => {

            // first start after installing: device with a dummy IP
            try {

                await C_DEVICES.add({
                    name: "Tasmota",
                    icon: M.ICON,
                    interfaces: [{
                        type: "ETHERNET",
                        description: "Tasmota HTTP",
                        settings: { socket: "tcp", host: DUMMY, port: 80 }
                    }],
                    labels: ["tasmota=true"]
                });

                logger.info(`Device "Tasmota" added, set the IP of the device on its interface (dummy ${DUMMY})`);

            } catch (err) {

                logger.error(err, "Could not add device");

            }

        });

        C_DEVICES.events.on("remove", teardown);

        C_DEVICES.events.on("update", (device) => {

            if (label(device, "tasmota") !== "true") {
                return;
            }

            if (device.enabled === false) {
                return teardown(device);
            }

            let entry = devices.get(device._id);

            // IP changed or IR presets (labels) changed: start over
            let presets = JSON.stringify(M.presets(device));

            if (entry && (entry.target !== target(device) || entry.presets !== presets)) {
                logger.info(`"${device.name}" changed, reconnect`);
                teardown(device);
            }

            setup(device);

        });

        // password entered/changed: poll now
        C_VAULT.events.on("update", (item) => {

            if (label(item, "tasmota") !== "true") {
                return;
            }

            let entry = devices.get(label(item, "device"));

            if (entry && entry.device.interfaces?.[0]?.settings?.host !== DUMMY) {
                entry.authWarned = false;
                poll(entry);
            }

        });

        discovery();

    });
};

module.exports.TIMING = TIMING;
module.exports.DUMMY = DUMMY;
