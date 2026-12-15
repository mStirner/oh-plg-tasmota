#!/usr/bin/env node
// Samsung IR codes (protocol SAMSUNG, 32 bit) for Tasmota: convert, decode, list, send
//
// Frame: 4 bytes, sent LSB first: address, address, command, ~command.
// Tasmota/IRremoteESP8266 shows the bits in send order, so every byte appears bit-reversed:
//   address 0x07 -> E0, command 0xE9 (HDMI1) -> 97 + inverted 68  =>  0xE0E09768
// Command bytes of Samsung TVs: https://www.edaboard.com/threads/moved-ir-command-for-shuting-down-television.342184/
// (values in brackets there are hidden "discrete" codes that are not on the remote)
// Full list, protocol & snapshots of the sources: docs/sources-samsung-ir.md
//
// Usage:
//   node tools/samsung-ir.js list                       known codes (+ label lines for the plugin)
//   node tools/samsung-ir.js code 0xE9 [--address 0x07] command byte -> 32 bit code
//   node tools/samsung-ir.js decode 0xE0E09768          32 bit code -> address/command
//   node tools/samsung-ir.js send <ip> <name|0xCMD|0xE0E0....> [--password <pw>]
//                                                       send via Tasmota HTTP (IRsend)

const http = require("http");

// command byte (address 0x07), name, status
// verified = tested on UE60J6240 (2015), edaboard = from the list above, common = widely used remote keys
const KNOWN = [
    [0x02, "Power (toggle)", "common"],
    [0x99, "Power on", "verified"],
    [0x98, "Power off", "verified"],
    [0xE9, "HDMI 1", "verified"],
    [0xBE, "HDMI 2", "verified"],
    [0xC2, "HDMI 3", "edaboard"],
    [0xC5, "HDMI 4", "edaboard"],
    [0xEC, "AV input", "edaboard"],
    [0x1B, "TV input", "edaboard"],
    [0x86, "Component", "edaboard"],
    [0x01, "Source", "common"],
    [0x07, "Volume up", "common"],
    [0x0B, "Volume down", "common"],
    [0x0F, "Mute", "common"],
    [0x12, "Channel up", "common"],
    [0x10, "Channel down", "common"],
    [0xBD, "Picture mode dynamic", "edaboard"],
    [0xDF, "Picture mode standard", "edaboard"],
    [0xDE, "Picture mode movie", "edaboard"],
    [0xE3, "Picture size 4:3", "edaboard"],
    [0xE4, "Picture size 16:9", "edaboard"],
    [0xD1, "Bluetooth pairing", "edaboard"]
];

const reverse = (byte) => {
    let out = 0;
    for (let i = 0; i < 8; i++) {
        out = (out << 1) | ((byte >> i) & 1);
    }
    return out;
};

const hex = (n, len = 2) => n.toString(16).toUpperCase().padStart(len, "0");

function encode(command, address = 0x07) {
    let a = reverse(address & 0xFF);
    let c = reverse(command & 0xFF);
    return `0x${hex(a)}${hex(a)}${hex(c)}${hex(~c & 0xFF)}`;
}

function decode(code) {

    let value = String(code).replace(/^0x/i, "").padStart(8, "0");

    if (!/^[0-9a-f]{8}$/i.test(value)) {
        throw new Error(`"${code}" is no 32 bit hex code`);
    }

    let [a1, a2, c, ci] = value.match(/../g).map((b) => parseInt(b, 16));

    return {
        address: reverse(a1),
        command: reverse(c),
        valid: a1 === a2 && ((c ^ ci) & 0xFF) === 0xFF
    };

}

const label = (name, code) => `ir=${name}|SAMSUNG|32|${code}`;
const irsend = (code) => JSON.stringify({ Protocol: "SAMSUNG", Bits: 32, Data: code });

const number = (str) => {
    let n = Number(str);
    if (!Number.isInteger(n) || n < 0 || n > 0xFF) {
        throw new Error(`"${str}" is no byte (0x00-0xFF)`);
    }
    return n;
};

// name, command byte (0xE9) or full code (0xE0E09768)
function resolve(arg, address) {

    let known = KNOWN.find(([, name]) => name.toLowerCase() === String(arg).toLowerCase());

    if (known) {
        return { name: known[1], code: encode(known[0], address) };
    }

    if (/^0x[0-9a-f]{8}$/i.test(arg)) {
        return { name: arg, code: `0x${arg.slice(2).toUpperCase()}` };
    }

    return { name: arg, code: encode(number(arg), address) };

}

function option(args, name, fallback = null) {
    let i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
}

function send(ip, code, password = null, port = 80) {
    return new Promise((resolve, reject) => {

        let query = `cmnd=${encodeURIComponent(`IRsend ${irsend(code)}`)}`;

        if (password) {
            query = `user=admin&password=${encodeURIComponent(password)}&${query}`;
        }

        http.get({ host: ip, port, path: `/cm?${query}`, timeout: 4000 }, (res) => {
            let body = "";
            res.on("data", (chunk) => body += chunk);
            res.on("end", () => resolve(body));
        }).on("timeout", function () {
            this.destroy(new Error("timeout"));
        }).on("error", reject);

    });
}


async function main([cmd, ...args]) {

    let address = number(option(args, "--address", "0x07"));

    switch (cmd) {

        case "list": {
            let width = Math.max(...KNOWN.map(([, name]) => name.length));
            console.log(`${"Name".padEnd(width)}  Cmd   Code        Status`);
            KNOWN.forEach(([command, name, status]) => {
                console.log(`${name.padEnd(width)}  0x${hex(command)}  ${encode(command, address)}  ${status}`);
            });
            console.log("\nLabels for the Tasmota device:");
            KNOWN.forEach(([command, name]) => console.log(label(name, encode(command, address))));
            break;
        }

        case "code": {
            let command = number(args[0]);
            let code = encode(command, address);
            console.log(`address 0x${hex(address)}, command 0x${hex(command)} -> ${code}`);
            console.log(`label:  ${label(`Cmd ${hex(command)}`, code)}`);
            console.log(`IRsend: IRsend ${irsend(code)}`);
            break;
        }

        case "decode": {
            let { address: a, command: c, valid } = decode(args[0]);
            let known = a === 0x07 ? KNOWN.find(([command]) => command === c) : null;
            console.log(`address 0x${hex(a)}, command 0x${hex(c)}${known ? ` (${known[1]})` : ""}${valid ? "" : "  -- not a valid Samsung frame (address/inverse do not match)"}`);
            break;
        }

        case "send": {
            let [ip, what] = args;
            if (!ip || !what) {
                throw new Error("usage: send <ip> <name|0xCMD|0xE0E0....>");
            }
            let { name, code } = resolve(what, address);
            console.log(`${name}: ${code} -> ${ip}`);
            console.log(await send(ip, code, option(args, "--password")));
            break;
        }

        default:
            console.log("usage: samsung-ir.js list | code <0xCMD> | decode <0xE0E0....> | send <ip> <name|0xCMD|code> [--address 0x07] [--password pw]");
            process.exitCode = cmd ? 1 : 0;

    }

}

if (require.main === module) {
    main(process.argv.slice(2)).catch((err) => {
        console.error(err.message);
        process.exitCode = 1;
    });
}

module.exports = { encode, decode, reverse, send, KNOWN };
