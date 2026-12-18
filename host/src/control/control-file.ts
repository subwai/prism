import { CONTROL_FILE_NAME, type ControlFileInfo, ControlFileSchema } from '#control/types';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse, safeParse } from 'valibot';

/**
 * Atomically writes `<dataDir>/control.json` with mode `0o600` so the local tray app can discover
 * the loopback control port and bearer token without ever seeing a half-written file.
 */
export function writeControlFile(dataDir: string, info: ControlFileInfo): void {
  const validated = parse(ControlFileSchema, info);
  mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, CONTROL_FILE_NAME);
  const temporaryPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/** Reads and validates `<dataDir>/control.json`, returning `null` if missing or invalid. */
export function readControlFile(dataDir: string): ControlFileInfo | null {
  const filePath = path.join(dataDir, CONTROL_FILE_NAME);
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }

  const validated = safeParse(ControlFileSchema, parsedJson);
  return validated.success ? validated.output : null;
}

/** Removes `<dataDir>/control.json` cleanly when the host shuts down. */
export function removeControlFile(dataDir: string): void {
  rmSync(path.join(dataDir, CONTROL_FILE_NAME), { force: true });
}
