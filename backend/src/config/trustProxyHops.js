function trustProxyHops(value = "1") {
    if (typeof value === "string" && value.trim() === "") {
        throw new Error("TRUST_PROXY_HOPS must be an integer from 0 to 10.");
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10) {
        throw new Error("TRUST_PROXY_HOPS must be an integer from 0 to 10.");
    }
    return parsed;
}

module.exports = trustProxyHops;
