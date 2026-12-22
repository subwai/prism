import {
  safeParseProtocolMessage,
  type SnapshotMetadata,
  SnapshotMetadataSchema,
} from '@prism/sync';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const META_FILE_NAME = 'snapshot-meta.json';
const SNAPSHOT_FILE_PREFIX = 'snapshot-';
const SNAPSHOT_FILE_SUFFIX = '.db.zst';

/** Persisted snapshot metadata record stored beside `.db.zst` files in `<dataDir>/snapshots/`. */
export interface PersistedSnapshotRecord {
  fileName: string;
  metadata: SnapshotMetadata;
  schemaVersion: number;
}

/** Generates a unique filename for a newly built zstd snapshot. */
export function newSnapshotFileName(): string {
  return `${SNAPSHOT_FILE_PREFIX}${randomUUID()}${SNAPSHOT_FILE_SUFFIX}`;
}

/** Streams a file through SHA-256 without buffering its bytes in memory. */
export async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

function isSafeSnapshotFileName(fileName: string): boolean {
  return (
    fileName.startsWith(SNAPSHOT_FILE_PREFIX) &&
    fileName.endsWith(SNAPSHOT_FILE_SUFFIX) &&
    !fileName.includes('/') &&
    !fileName.includes('\\') &&
    !fileName.includes('..')
  );
}

/** Atomically writes `snapshot-meta.json` inside `snapshotsDir`. */
export async function writePersistedSnapshotMeta(
  snapshotsDir: string,
  record: PersistedSnapshotRecord,
): Promise<void> {
  const metaPath = path.join(snapshotsDir, META_FILE_NAME);
  const tempPath = path.join(snapshotsDir, `.${META_FILE_NAME}.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await rename(tempPath, metaPath);
}

/** Loads a valid persisted snapshot matching `libraryId` and `expectedEpoch`, cleaning orphans. */
export async function loadPersistedSnapshot(options: {
  expectedEpoch: string | null;
  libraryId: string;
  snapshotsDir: string;
}): Promise<{ filePath: string; metadata: SnapshotMetadata; schemaVersion: number } | null> {
  const { expectedEpoch, libraryId, snapshotsDir } = options;
  const metaPath = path.join(snapshotsDir, META_FILE_NAME);
  let loaded: { filePath: string; metadata: SnapshotMetadata; schemaVersion: number } | null = null;
  let keptFileName: string | null = null;

  try {
    const parsed = JSON.parse(await readFile(metaPath, 'utf8')) as Partial<PersistedSnapshotRecord>;
    const validMeta = safeParseProtocolMessage(SnapshotMetadataSchema, parsed.metadata);
    if (
      validMeta.kind === 'valid' &&
      typeof parsed.fileName === 'string' &&
      isSafeSnapshotFileName(parsed.fileName) &&
      typeof parsed.schemaVersion === 'number' &&
      validMeta.value.libraryId === libraryId
    ) {
      const filePath = path.join(snapshotsDir, parsed.fileName);
      const info = await stat(filePath).catch(() => null);
      if (
        info?.isFile() &&
        info.size === validMeta.value.compressedBytes &&
        (expectedEpoch === null || expectedEpoch === validMeta.value.catalogEpoch)
      ) {
        loaded = { filePath, metadata: validMeta.value, schemaVersion: parsed.schemaVersion };
        keptFileName = parsed.fileName;
      }
    }
  } catch {
    // Missing or malformed metadata simply means a fresh snapshot will be built on demand.
  }

  const entries = await readdir(snapshotsDir).catch(() => []);
  await Promise.all(
    entries
      .filter((name) => name !== META_FILE_NAME && name !== keptFileName)
      .map((name) => rm(path.join(snapshotsDir, name), { force: true })),
  );
  return loaded;
}
