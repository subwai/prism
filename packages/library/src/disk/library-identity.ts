import { moveWithoutReplacing, type VolumeIdentity, volumeIdentity } from '@prism/fs-native';
import { LIBRARY_ID_FILE } from '@prism/media';
import { errorMessage } from '@prism/shared';
import { isNameTaken, isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { randomUUID } from 'node:crypto';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';

// "Missing is not empty": an unmounted drive, a drive letter that arrives late after a reboot, or
// an empty mount-point folder left behind must look offline to a host, never like an empty library
// whose photos were deleted. A writing host checks a small JSON identity file at the library's
// root (`.prism-library.json`), created only when an owner explicitly sets up the host and never
// recreated automatically if missing. A read-only host may not write into the library at all, so
// it checks the disk volume's serial/UUID and the root folder's own file ID saved in its private
// data instead.

export { type VolumeIdentity } from '@prism/fs-native';
export { LIBRARY_ID_FILE } from '@prism/media';

/** Schema version written to and accepted from `.prism-library.json`. */
export const LIBRARY_ID_VERSION = 1 as const;

/**
 * What the library ID file (`.prism-library.json`) at a writing host's library root holds.
 *
 * Keeping `noBackup` and `everPrimary` inside the library folder alongside the host's private data
 * means a reinstalled host or new system disk cannot silently lose those safety flags.
 */
export interface LibraryIdRecord {
  /** Format version. Readers refuse unknown versions rather than guessing. */
  version: typeof LIBRARY_ID_VERSION;
  /** Stable identifier for this library across hosts and clients. */
  libraryId: string;
  /** Whether the owner marked this library as having no separate backup. */
  noBackup: boolean;
  /** Whether this folder has ever served as a primary host, guarding against turning it into a mirror. */
  everPrimary: boolean;
  /** ISO-8601 timestamp recording when the library ID file was created. */
  createdAt: string;
}

/**
 * What a host expects to find at the library root to confirm the right disk and folder are there.
 */
export type ExpectedLibraryIdentity =
  | {
      /** Writing host: checks `.prism-library.json` at the library root. */
      kind: 'file';
      /** Expected `libraryId` recorded inside `.prism-library.json`. */
      libraryId: string;
    }
  | {
      /** Read-only host: checks the disk volume and root folder ID without writing to the library. */
      kind: 'volume';
      /** Persistent volume serial or UUID saved when the host was set up. */
      volumeId: string;
      /** Exact unsigned decimal file ID (inode or NTFS/ReFS file ID) of the library root folder. */
      rootFileId: string;
    };

/** Whether the library at the checked root matches what the host expects. */
export type LibraryIdentityResult = { kind: 'online' } | { kind: 'offline'; reason: string };

/**
 * Validates `value` as a version-1 `LibraryIdRecord`, throwing a clear error on unknown versions
 * or invalid fields so callers never guess or silently treat corrupt files as missing.
 */
export function parseLibraryIdRecord(value: unknown): LibraryIdRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid library ID file (${LIBRARY_ID_FILE}): expected a JSON object.`);
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== LIBRARY_ID_VERSION) {
    if (typeof candidate.version === 'number') {
      throw new TypeError(
        `Unsupported library ID file version ${candidate.version} (expected ${LIBRARY_ID_VERSION}).`,
      );
    }
    throw new TypeError(
      `Invalid library ID file (${LIBRARY_ID_FILE}): missing or invalid version.`,
    );
  }
  if (typeof candidate.libraryId !== 'string' || candidate.libraryId.trim() === '') {
    throw new TypeError(
      `Invalid library ID file (${LIBRARY_ID_FILE}): missing or invalid libraryId.`,
    );
  }
  if (typeof candidate.noBackup !== 'boolean') {
    throw new TypeError(
      `Invalid library ID file (${LIBRARY_ID_FILE}): missing or invalid noBackup.`,
    );
  }
  if (typeof candidate.everPrimary !== 'boolean') {
    throw new TypeError(
      `Invalid library ID file (${LIBRARY_ID_FILE}): missing or invalid everPrimary.`,
    );
  }
  if (
    typeof candidate.createdAt !== 'string' ||
    candidate.createdAt.trim() === '' ||
    Number.isNaN(Date.parse(candidate.createdAt))
  ) {
    throw new Error(`Invalid library ID file (${LIBRARY_ID_FILE}): missing or invalid createdAt.`);
  }
  return {
    createdAt: candidate.createdAt,
    everPrimary: candidate.everPrimary,
    libraryId: candidate.libraryId,
    noBackup: candidate.noBackup,
    version: LIBRARY_ID_VERSION,
  };
}

/**
 * Reads and validates `.prism-library.json` at `root`. Returns `null` when the file (or `root`) is
 * not there, and throws on invalid JSON, unsupported schema versions, or disk errors.
 */
export async function readLibraryIdFile(root: string): Promise<LibraryIdRecord | null> {
  let raw: string;
  try {
    raw = await readFile(path.join(root, LIBRARY_ID_FILE), 'utf8');
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid library ID file (${LIBRARY_ID_FILE}): not valid JSON.`, {
      cause: error,
    });
  }
  return parseLibraryIdRecord(parsed);
}

/**
 * Whether a library ID file is at `root`, whatever it holds. Rejects when the disk can't say, as
 * an offline share can't, rather than answering no: a missing answer is not a missing file.
 */
export async function hasLibraryIdFile(root: string): Promise<boolean> {
  try {
    await lstat(path.join(root, LIBRARY_ID_FILE));
    return true;
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * Writes a new `.prism-library.json` at `root`, flushed to a temporary file first and moved into
 * place without replacing any existing file.
 *
 * Call this only when an owner explicitly sets up a writing host. If a library ID file already
 * exists at `root`, this refuses to overwrite it and rejects with `EEXIST`.
 */
export async function writeLibraryIdFile(root: string, record: LibraryIdRecord): Promise<void> {
  const validated = parseLibraryIdRecord(record);
  const target = path.join(root, LIBRARY_ID_FILE);
  const temp = path.join(root, `.prism-library-${randomUUID()}.tmp`);
  const content = `${JSON.stringify(validated, null, 2)}\n`;
  const handle = await open(temp, 'wx');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => null);
    await unlink(temp).catch(() => null);
    throw error;
  }
  await handle.close();
  try {
    await moveWithoutReplacing(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => null);
    if (isNameTaken(error)) {
      throw Object.assign(new Error(`Library ID file (${LIBRARY_ID_FILE}) already exists.`), {
        cause: error,
        code: 'EEXIST',
      });
    }
    throw error;
  }
}

/**
 * Reads the disk volume identifier and root folder file ID of `root` so a read-only host can save
 * them in its own private data during setup without writing anything into the library.
 */
export function readVolumeIdentity(root: string): Promise<VolumeIdentity> {
  return volumeIdentity(root);
}

async function missingIdFileResult(root: string): Promise<LibraryIdentityResult> {
  try {
    await lstat(root);
  } catch (error) {
    return {
      kind: 'offline',
      reason: isNotFoundOrNotAFolder(error)
        ? 'The library folder is not available.'
        : errorMessage(error),
    };
  }
  return {
    kind: 'offline',
    reason: `The library ID file (${LIBRARY_ID_FILE}) is missing.`,
  };
}

async function checkFileIdentity(
  root: string,
  expectedLibraryId: string,
): Promise<LibraryIdentityResult> {
  let record: LibraryIdRecord | null;
  try {
    record = await readLibraryIdFile(root);
  } catch (error) {
    return { kind: 'offline', reason: errorMessage(error) };
  }
  if (!record) {
    return missingIdFileResult(root);
  }
  if (record.libraryId !== expectedLibraryId) {
    return {
      kind: 'offline',
      reason: `The library ID at this folder (${record.libraryId}) does not match the expected library (${expectedLibraryId}).`,
    };
  }
  return { kind: 'online' };
}

async function checkVolumeIdentity(
  root: string,
  expected: { volumeId: string; rootFileId: string },
): Promise<LibraryIdentityResult> {
  let actual: VolumeIdentity;
  try {
    actual = await volumeIdentity(root);
  } catch (error) {
    return {
      kind: 'offline',
      reason: isNotFoundOrNotAFolder(error)
        ? 'The library folder is not available.'
        : errorMessage(error),
    };
  }
  if (actual.volumeId !== expected.volumeId) {
    return {
      kind: 'offline',
      reason: 'The disk mounted at the library path does not match the expected volume.',
    };
  }
  if (actual.rootFileId !== expected.rootFileId) {
    return {
      kind: 'offline',
      reason: 'The folder at the library path is not the expected library root folder.',
    };
  }
  return { kind: 'online' };
}

/**
 * Checks whether `root` still holds the library `expected` by a host. Any missing folder, missing
 * or mismatched library ID file, wrong mounted volume, replaced root folder, or disk error returns
 * `{ kind: 'offline', reason }` so the library pauses instead of treating the folder as empty.
 */
export function checkLibraryIdentity(
  root: string,
  expected: ExpectedLibraryIdentity,
): Promise<LibraryIdentityResult> {
  switch (expected.kind) {
    case 'file': {
      return checkFileIdentity(root, expected.libraryId);
    }
    default: {
      return checkVolumeIdentity(root, expected);
    }
  }
}
