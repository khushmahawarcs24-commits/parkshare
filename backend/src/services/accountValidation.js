const emailAddress = (value) =>
    typeof value === "string" ? value.trim().toLowerCase() : "";

const validEmail = (value) => value.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validName = (value) => typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 100;
const validPhone = (value) => typeof value === "string" && /^\+?[0-9]{7,15}$/.test(value.trim());
const validPassword = (value) => typeof value === "string" && value.length >= 8 && Buffer.byteLength(value) <= 72;

module.exports = { emailAddress, validEmail, validName, validPhone, validPassword };
