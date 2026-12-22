import { CONTROL_FILE_NAME, type ControlFileInfo, ControlFileSchema } from '#control/types';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse, safeParse } from 'valibot';

/**
 * Atomically writes `<controlDir>/control.json` with mode `0o600` so the local desktop app can
 * discover the loopback control port and bearer token without ever seeing a half-written file.
 */
export function writeControlFile(controlDir: string, info: ControlFileInfo): void {
  const validated = parse(ControlFileSchema, info);
  mkdirSync(controlDir, { recursive: true });
  const filePath = path.join(controlDir, CONTROL_FILE_NAME);
  const temporaryPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/** Reads and validates `<controlDir>/control.json`, returning `null` if missing or invalid. */
export function readControlFile(controlDir: string): ControlFileInfo | null {
  const filePath = path.join(controlDir, CONTROL_FILE_NAME);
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

/** Removes `<controlDir>/control.json` cleanly when the host shuts down. */
export function removeControlFile(controlDir: string): void {
  rmSync(path.join(controlDir, CONTROL_FILE_NAME), { force: true });
}
