import { createDefaultLogger } from './actions';
import { runAction } from './runner';

async function main(): Promise<void> {
  const logger = createDefaultLogger();
  try {
    await runAction({ logger });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(message);
    process.exitCode = 1;
  }
}

void main();
