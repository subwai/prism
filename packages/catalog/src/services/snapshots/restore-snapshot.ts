import { inspectIndexFile, prepareIndexForSwap } from '#database/photo-index/open';
import { deleteSqliteFiles, deleteSqliteSidecars } from '@prism/shared/sqlite';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';

/** Options for restoring and verifying a downloaded catalog snapshot on a client. */
export interface RestoreSnapshotOptions {
  /** Path to the downloaded zstd-compressed snapshot file. */
  snapshotFile: string;
  /** Path to the standalone catalog file to replace atomically. */
  targetFile: string;
  /** If provided, rejects the snapshot when its `catalog_meta.epoch` does not match. */
  expectedEpoch?: string;
  /** Whether to migrate an older-schema snapshot up to this build's schema before swapping. */
  migrateOlder?: boolean;
  /** Called before migrating an older-schema snapshot. */
  onUpgrading?: () => void;
  /** Called right before replacing `targetFile`, so callers can close open connections first. */
  beforeSwap?: () => Promise<void> | void;
}

/** Metadata verified inside a restored catalog snapshot. */
export interface RestoredSnapshotMetadata {
  epoch: string;
  changeNumber: number;
  minRetainedChangeNumber: number;
  schemaVersion: number;
  migrations: string[];
  rawBytes: number;
}

/** Result of restoring a snapshot into place. */
export type RestoreSnapshotResult =
  | { kind: 'restored'; metadata: RestoredSnapshotMetadata }
  | {
      kind: 'restoredReadOnlyNewer';
      metadata: RestoredSnapshotMetadata;
      /** Migrations present in the snapshot that this build does not know. */
      unknownMigrations: string[];
    };

/**
 * Decompresses `snapshotFile` via streaming zstd into a temporary file beside `targetFile`,
 * verifies SQLite integrity, migrations, and optional expected epoch, migrates an older schema if
 * enabled, and atomically swaps the verified catalog into `targetFile`.
 *
 * If the snapshot has migrations newer than this build knows, it is swapped in untouched and
 * reported as `restoredReadOnlyNewer` so the client opens it read-only and prompts to update.
 */
export async function restoreSnapshot(
  options: RestoreSnapshotOptions,
): Promise<RestoreSnapshotResult> {
  const {
    beforeSwap,
    expectedEpoch,
    migrateOlder = true,
    onUpgrading,
    snapshotFile,
    targetFile,
  } = options;
  const directory = path.dirname(targetFile);
  await mkdir(directory, { recursive: true });
  const tempFile = path.join(directory, `.${path.basename(targetFile)}.${randomUUID()}.restore.db`);
  let swapped = false;

  try {
    await pipeline(
      createReadStream(snapshotFile),
      createZstdDecompress(),
      createWriteStream(tempFile),
    );

    let inspection = inspectIndexFile(tempFile);
    if (expectedEpoch !== undefined && inspection.meta?.epoch !== expectedEpoch) {
      throw new Error(
        `Snapshot epoch mismatch: expected ${expectedEpoch}, got ${inspection.meta?.epoch ?? 'none'}.`,
      );
    }

    if (inspection.migrations.kind === 'olderSchema' && migrateOlder) {
      prepareIndexForSwap(tempFile, { migrateOlder: true, onUpgrading });
      inspection = inspectIndexFile(tempFile);
    }

    if (!inspection.meta) {
      throw new Error('Snapshot is missing catalog_meta.');
    }

    const { size: rawBytes } = await stat(tempFile);
    const metadata: RestoredSnapshotMetadata = {
      changeNumber: inspection.meta.changeNumber,
      epoch: inspection.meta.epoch,
      migrations: inspection.migrations.applied,
      minRetainedChangeNumber: inspection.meta.minRetainedChangeNumber,
      rawBytes,
      schemaVersion: inspection.meta.schemaVersion,
    };

    await beforeSwap?.();
    deleteSqliteSidecars(targetFile);
    await rename(tempFile, targetFile);
    swapped = true;

    if (inspection.migrations.kind === 'newerSchema') {
      return {
        kind: 'restoredReadOnlyNewer',
        metadata,
        unknownMigrations: inspection.migrations.unknownMigrations,
      };
    }
    return { kind: 'restored', metadata };
  } finally {
    if (!swapped) {
      deleteSqliteFiles(tempFile);
    }
  }
}
