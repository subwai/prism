// An operation-log entry is stored and sent as its exact JSON text, and its hash is taken over
// that text. The hash only names the entry, for the signed records that say where one primary's log
// ends and the next one's carries on. Keeping the text, not an object, means every machine hashes the
// very same bytes; re-encoding an object could order or space it differently.

import { hashText } from '#auth/signed-text';
import {
  type OperationEntry,
  OperationEntrySchema,
  READABLE_OPERATION_FORMATS,
} from '#operations/operation-schema';
import { parseJsonText, parseProtocolMessage } from '#protocol/primitives';
import { readVersionedRecord } from '#protocol/read-versioned-record';

/**
 * The longest entry text accepted, in characters. An entry with the most changed ranges
 * allowed is under a quarter of a megabyte; every other kind is a few hundred bytes.
 */
export const MAX_OPERATION_TEXT_LENGTH = 1024 * 1024;

/**
 * Put in front of the text before hashing, so an entry's hash can never equal the hash of some
 * other kind of record with the same text.
 */
const HASH_CONTEXT = 'prism-operation\n';

/** Returns an entry's hash, `sha256:<hex>`, from its exact text. */
export function hashOperation(entryText: string): string {
  return hashText(HASH_CONTEXT, entryText);
}

/** Writes an entry as text and hashes it. Throws if the entry isn't valid. */
export function encodeOperation(entry: OperationEntry): { entryText: string; hash: string } {
  const entryText = JSON.stringify(parseProtocolMessage(OperationEntrySchema, entry));
  if (entryText.length > MAX_OPERATION_TEXT_LENGTH) {
    throw new Error('An operation entry is too long.');
  }
  return { entryText, hash: hashOperation(entryText) };
}

export type ReadOperationResult =
  | { entry: OperationEntry; hash: string; kind: 'valid' }
  /**
   * The entry is in a format this build can't read. A mirror stops pulling here and asks to be
   * updated; it never skips the entry or applies part of it.
   */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' };

/** Checks an entry's text: its length, its format version, then its fields. Never throws. */
export function readOperation(entryText: string): ReadOperationResult {
  if (entryText.length > MAX_OPERATION_TEXT_LENGTH) {
    return { issues: ['An operation entry is too long.'], kind: 'malformed' };
  }
  const result = readVersionedRecord(parseJsonText(entryText), {
    readableFormats: READABLE_OPERATION_FORMATS,
    schema: OperationEntrySchema,
  });
  return result.kind === 'valid'
    ? { entry: result.value, hash: hashOperation(entryText), kind: 'valid' }
    : result;
}
