const redisClient = require("../config/redis");

const versionKey = "parkshare:cache:parking-search:version";

async function getParkingSearchCacheVersion() {
    try {
        return (await redisClient.get(versionKey)) || "0";
    } catch (error) {
        console.error("Parking search cache version read failed:", error.name);
        return null;
    }
}

async function invalidateParkingSearchCache() {
    try {
        await redisClient.incr(versionKey);
        return true;
    } catch (error) {
        console.error("Parking search cache invalidation failed:", error.name);
        return false;
    }
}

async function shouldCacheSearchResult(client, admissionKey) {
    try {
        return (await client.set(admissionKey, "1", { EX: 10, NX: true })) !== "OK";
    } catch (error) {
        console.error("Parking search cache admission failed:", error.name);
        return false;
    }
}

module.exports = {
    getParkingSearchCacheVersion,
    invalidateParkingSearchCache,
    shouldCacheSearchResult,
};
