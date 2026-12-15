// Tasmota HTTP API: GET /cm?cmnd=<command>[&user=admin&password=<pw>] -> JSON
// https://tasmota.github.io/docs/Commands/#with-web-requests

const { request } = require("./http.js");

const TIMEOUT = 4000;

/**
 * @param {Object} iface ETHERNET interface (port 80)
 * @param {String} command e.g. "Status 0", "Power1 On", "IRsend {...}"
 * @param {String} [password] web password (WebPassword), user is always "admin"
 * @returns {Promise<Object>} parsed JSON answer
 */
async function cmnd(iface, command, password = null, timeout = TIMEOUT) {

    let query = `cmnd=${encodeURIComponent(command)}`;

    if (password) {
        query = `user=admin&password=${encodeURIComponent(password)}&${query}`;
    }

    let { status, body } = await request(iface, "GET", `/cm?${query}`, { timeout });

    if (status === 401) {
        throw Object.assign(new Error("Unauthorized: wrong/missing web password (vault secret PASSWORD)"), { code: "EAUTH" });
    }

    if (status !== 200) {
        throw Object.assign(new Error(`HTTP ${status}: ${String(body).slice(0, 200)}`), { code: "EHTTP" });
    }

    let json = null;

    try {
        json = JSON.parse(body);
    } catch (err) {
        throw Object.assign(new Error(`Invalid answer: ${String(body).slice(0, 200)}`), { code: "EHTTP" });
    }

    if (json?.WARNING && /password/i.test(json.WARNING)) {
        throw Object.assign(new Error(`Unauthorized: ${json.WARNING} (vault secret PASSWORD)`), { code: "EAUTH" });
    }

    if (json?.Command === "Unknown") {
        throw Object.assign(new Error(`Unknown command "${command.split(" ")[0]}"`), { code: "EUNKNOWN" });
    }

    return json;

}

module.exports = { cmnd, TIMEOUT };
