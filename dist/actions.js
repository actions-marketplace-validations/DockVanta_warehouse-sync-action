"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDefaultLogger = createDefaultLogger;
exports.getInput = getInput;
exports.setOutput = setOutput;
exports.parseBooleanInput = parseBooleanInput;
exports.parseIntegerInput = parseIntegerInput;
exports.parseNumberInput = parseNumberInput;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
function createDefaultLogger(stdout = process.stdout, stderr = process.stderr) {
    return {
        info: (message) => {
            stdout.write(`${message}${node_os_1.EOL}`);
        },
        warning: (message) => {
            stdout.write(`::warning::${escapeCommandValue(message)}${node_os_1.EOL}`);
        },
        error: (message) => {
            stderr.write(`::error::${escapeCommandValue(message)}${node_os_1.EOL}`);
        },
        mask: (value) => {
            const trimmed = value.trim();
            if (trimmed) {
                stdout.write(`::add-mask::${escapeCommandValue(trimmed)}${node_os_1.EOL}`);
            }
        },
    };
}
function escapeCommandValue(value) {
    return value.replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
function getInput(name, env = process.env, options = {}) {
    const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
    const raw = env[key] ?? '';
    const value = options.trimWhitespace === false ? raw : raw.trim();
    if (options.required && !value) {
        throw new Error(`Input required and not supplied: ${name}`);
    }
    return value;
}
function setOutput(name, value, env = process.env) {
    const outputPath = env.GITHUB_OUTPUT?.trim();
    if (!outputPath) {
        return;
    }
    const delimiter = `ghadelimiter_${(0, node_crypto_1.randomUUID)()}`;
    const payload = `${name}<<${delimiter}${node_os_1.EOL}${value}${node_os_1.EOL}${delimiter}${node_os_1.EOL}`;
    (0, node_fs_1.appendFileSync)(outputPath, payload, { encoding: 'utf8' });
}
function parseBooleanInput(raw, defaultValue, name) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
        return defaultValue;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
    }
    throw new Error(`Invalid boolean value for "${name}": "${raw}". Expected true or false.`);
}
function parseIntegerInput(raw, defaultValue, name, bounds) {
    const trimmed = raw.trim();
    if (!trimmed) {
        return defaultValue;
    }
    if (!/^-?\d+$/.test(trimmed)) {
        throw new Error(`Invalid integer value for "${name}": "${raw}".`);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`Invalid integer value for "${name}": "${raw}".`);
    }
    if (bounds?.min !== undefined && parsed < bounds.min) {
        throw new Error(`Input "${name}" must be >= ${bounds.min} (got ${parsed}).`);
    }
    if (bounds?.max !== undefined && parsed > bounds.max) {
        throw new Error(`Input "${name}" must be <= ${bounds.max} (got ${parsed}).`);
    }
    return parsed;
}
function parseNumberInput(raw, defaultValue, name, bounds) {
    const trimmed = raw.trim();
    if (!trimmed) {
        return defaultValue;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid numeric value for "${name}": "${raw}".`);
    }
    if (bounds?.min !== undefined && parsed < bounds.min) {
        throw new Error(`Input "${name}" must be >= ${bounds.min} (got ${parsed}).`);
    }
    if (bounds?.max !== undefined && parsed > bounds.max) {
        throw new Error(`Input "${name}" must be <= ${bounds.max} (got ${parsed}).`);
    }
    return parsed;
}
