// HTTP request over a device interface (connector bridge, iface.httpAgent())

function request(iface, method, path, { body = null, headers = {}, timeout = 5000 } = {}) {

    let { host, port } = iface.settings;

    return new Promise((resolve, reject) => {

        let payload = body === null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));

        let req = require("http").request({
            host,
            port,
            path,
            method,
            agent: iface.httpAgent({ keepAlive: false }),
            headers: {
                "Connection": "close",
                ...(payload ? { "Content-Length": payload.length } : {}),
                ...headers
            }
        }, (res) => {

            let chunks = [];

            res.on("data", (chunk) => chunks.push(chunk));
            res.on("error", reject);
            res.on("end", () => {
                resolve({
                    status: res.statusCode,
                    body: Buffer.concat(chunks).toString()
                });
            });

        });

        req.setTimeout(timeout, () => {
            req.destroy(Object.assign(new Error(`Request timeout (${method} ${path})`), { code: "ETIMEDOUT" }));
        });

        req.on("error", reject);
        req.end(payload);

    });

}

module.exports = { request };
