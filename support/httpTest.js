const nodeTest = require("node:test").test;

const SERVER_URL = "http://localhost:3000/";

let serverIsUp;

function checkServer() {
    if (!serverIsUp) {
        serverIsUp = fetch(SERVER_URL, { signal: AbortSignal.timeout(1000) }).then(
            () => true,
            () => false
        );
    }

    return serverIsUp;
}

function test(name, fn) {
    return nodeTest(name, async (t) => {
        if (!(await checkServer())) {
            t.skip("Server non raggiungibile su localhost:3000");
            return;
        }

        return fn(t);
    });
}

module.exports = { test };
