const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldCacheSearchResult } = require("../src/services/parkingSearchCache");

test("only repeated search keys are admitted to the result cache", async () => {
    const values = new Map();
    const writes = [];
    const client = {
        async set(key, value, options) {
            writes.push({ key, value, options });
            if (options.NX && values.has(key)) return null;
            values.set(key, value);
            return "OK";
        },
    };

    assert.equal(await shouldCacheSearchResult(client, "search-a"), false);
    assert.equal(await shouldCacheSearchResult(client, "search-a"), true);
    assert.equal(await shouldCacheSearchResult(client, "search-b"), false);
    assert.deepEqual(writes[0], { key: "search-a", value: "1", options: { EX: 10, NX: true } });
    assert.equal(writes.length, 3);
});

test("cache admission failure leaves result caching disabled", async () => {
    const client = { async set() { throw new Error("Redis unavailable"); } };
    const originalError = console.error;
    console.error = () => {};
    try {
        assert.equal(await shouldCacheSearchResult(client, "search-a"), false);
    } finally {
        console.error = originalError;
    }
});
