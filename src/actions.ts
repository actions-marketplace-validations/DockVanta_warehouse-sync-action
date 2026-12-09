import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { EOL } from 'node:os';

export type EnvMap = Record<string, string | undefined>;

export interface Logger {
  info: (message: string) => void;
  warning: (message: string) => void;
  error: (message: string) => void;
  mask: (value: string) => void;
}

export function createDefaultLogger(
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): Logger {
  return {
    info: (message: string) => {
      stdout.write(`${message}${EOL}`);
    },
    warning: (message: string) => {
      stdout.write(`::warning::${escapeCommandValue(message)}${EOL}`);
    },
    error: (message: string) => {
      stderr.write(`::error::${escapeCommandValue(message)}${EOL}`);
    },
    mask: (value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        stdout.write(`::add-mask::${escapeCommandValue(trimmed)}${EOL}`);
      }
    },
  };
}

function escapeCommandValue(value: string): string {
  return value.replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function getInput(
  name: string,
  env: EnvMap = process.env,
  options: { required?: boolean; trimWhitespace?: boolean } = {},
): string {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const raw = env[key] ?? '';
  const value = options.trimWhitespace === false ? raw : raw.trim();
  if (options.required && !value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return value;
}

export function setOutput(
  name: string,
  value: string,
  env: EnvMap = process.env,
): void {
  const outputPath = env.GITHUB_OUTPUT?.trim();
  if (!outputPath) {
    return;
  }

  const delimiter = `ghadelimiter_${randomUUID()}`;
  const payload = `${name}<<${delimiter}${EOL}${value}${EOL}${delimiter}${EOL}`;
  appendFileSync(outputPath, payload, { encoding: 'utf8' });
}

export function parseBooleanInput(raw: string, defaultValue: boolean, name: string): boolean {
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

export function parseIntegerInput(
  raw: string,
  defaultValue: number | undefined,
  name: string,
  bounds?: { min?: number; max?: number },
): number | undefined {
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

export function parseNumberInput(
  raw: string,
  defaultValue: number,
  name: string,
  bounds?: { min?: number; max?: number },
): number {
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
