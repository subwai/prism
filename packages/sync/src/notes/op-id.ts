import { randomBytes } from 'node:crypto';

/** Returns a new note ID: 128 random bits as 32 lowercase hex characters. */
export function createOpId(): string {
  return randomBytes(16).toString('hex');
}
