"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const actions_1 = require("./actions");
const runner_1 = require("./runner");
async function main() {
    const logger = (0, actions_1.createDefaultLogger)();
    try {
        await (0, runner_1.runAction)({ logger });
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(message);
        process.exitCode = 1;
    }
}
void main();
