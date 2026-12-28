const { createHash, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");

const sessionId = (token) => createHash("sha256").update(token).digest("hex");

const signAccess = (user, refreshToken) => jwt.sign(
    { userId: user.id, type: "access", sid: sessionId(refreshToken) },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
);

const signRefresh = (user) => jwt.sign(
    { userId: user.id, type: "refresh" },
    process.env.JWT_SECRET,
    { expiresIn: "7d", jwtid: randomUUID() }
);

module.exports = { sessionId, signAccess, signRefresh };
