import { CONTROL_FILE_NAME, type ControlFileInfo, ControlFileSchema } from '#control/types';
import { writeJsonAtomicSync } from '@prism/shared/atomic-json';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { parse, safeParse } from 'valibot';

/**
 * Atomically writes `<controlDir>/control.json` with mode `0o600` so the local desktop app can
 * discover the loopback control port and bearer token without ever seeing a half-written file.
 */
export function writeControlFile(controlDir: string, info: ControlFileInfo): void {
  const validated = parse(ControlFileSchema, info);
  writeJsonAtomicSync(path.join(controlDir, CONTROL_FILE_NAME), validated, { private: true });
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
