const test = require("node:test");
const assert = require("node:assert/strict");
const trustProxyHops = require("../src/config/trustProxyHops");

test("defaults to one trusted local reverse proxy", () => {
    assert.equal(trustProxyHops(), 1);
});

test("accepts explicit zero and a multi-hop edge topology", () => {
    assert.equal(trustProxyHops("0"), 0);
    assert.equal(trustProxyHops("2"), 2);
});

test("rejects invalid and unbounded hop values", () => {
    for (const value of ["", "1.5", "-1", "11", "many"]) {
        assert.throws(() => trustProxyHops(value), /TRUST_PROXY_HOPS must be an integer/);
    }
});
