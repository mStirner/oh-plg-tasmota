// tools/samsung-ir.js: conversion against codes known from real TVs, send via HTTP
const { test } = require("node:test");
const assert = require("assert");
const ir = require("../tools/samsung-ir.js");
const { FakeTasmota } = require("./fake-tasmota.js");

test("encode/decode", () => {
    // verified on the UE60J6240 + well known remote codes
    assert.strictEqual(ir.encode(0x99), "0xE0E09966");
    assert.strictEqual(ir.encode(0x98), "0xE0E019E6");
    assert.strictEqual(ir.encode(0xE9), "0xE0E09768");
    assert.strictEqual(ir.encode(0xBE), "0xE0E07D82");
    assert.strictEqual(ir.encode(0x02), "0xE0E040BF");
    assert.strictEqual(ir.encode(0x07), "0xE0E0E01F");
    assert.deepStrictEqual(ir.decode("0xE0E09768"), { address: 0x07, command: 0xE9, valid: true });
    assert.strictEqual(ir.decode("0xE0E09769").valid, false);
    ir.KNOWN.forEach(([cmd]) => assert.strictEqual(ir.decode(ir.encode(cmd)).command, cmd));
});

test("send: IRsend via HTTP", async () => {
    let fake = await new FakeTasmota().listen();
    try {
        let body = await ir.send("127.0.0.1", ir.encode(0xBE), null, fake.port);
        assert.deepStrictEqual(JSON.parse(body), { IRSend: "Done" });
        assert.deepStrictEqual(fake.irSent.at(-1), { Protocol: "SAMSUNG", Bits: 32, Data: "0xE0E07D82" });
    } finally {
        await fake.close();
    }
});
