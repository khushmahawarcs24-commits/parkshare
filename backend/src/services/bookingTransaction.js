const db = require("../config/db");

function bookingError(status, message) {
    return Object.assign(new Error(message), { status, expose:true });
}

async function transaction(work) {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function bookingHandler(action) {
    return async (req, res, next) => {
        try { return await action(req, res); }
        catch (error) {
            if (error.expose===true && error.status) return res.status(error.status).json({ message: error.message });
            return next(error);
        }
    };
}

module.exports = { transaction, bookingHandler, bookingError };
