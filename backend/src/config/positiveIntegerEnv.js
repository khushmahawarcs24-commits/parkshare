function positiveIntegerFromEnv(name, defaultValue) {
    const rawValue = process.env[name]?.trim();
    const value = rawValue ? Number(rawValue) : defaultValue;
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error(`${name} must be a positive integer.`);
    }
    return value;
}

module.exports = positiveIntegerFromEnv;
