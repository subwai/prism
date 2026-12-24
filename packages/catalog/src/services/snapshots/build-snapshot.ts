import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import { inspectIndexFile, openIndexForSnapshot } from '#database/photo-index/open';
import { ensureCatalogMeta, vacuumInto } from '#repositories/catalog-meta';
import { deleteSqliteFiles } from '@prism/shared/sqlite';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdCompress, constants as zlibConstants } from 'node:zlib';

/** Default zstd compression level: fast (~0.6 s for an 866 MB catalog) with ~5× compression. */
export const DEFAULT_SNAPSHOT_COMPRESSION_LEVEL = 3;

/** Options for building a compressed catalog snapshot. */
export interface BuildSnapshotOptions {
  /** Destination path for the zstd-compressed snapshot file. */
  outputFile: string;
  /** Zstd compression level (default 3). */
  compressionLevel?: number;
}

/** Metadata describing a built catalog snapshot, guaranteed consistent with its bytes. */
export interface SnapshotMetadata {
  /** Catalog epoch captured inside the snapshot. */
  epoch: string;
  /** Highest change number included in the snapshot. */
  changeNumber: number;
  /** Oldest change number retained in `removed_rows` inside the snapshot. */
  minRetainedChangeNumber: number;
  /** Sync change-row schema version recorded in the snapshot. */
  schemaVersion: number;
  /** Ordered list of Drizzle migration names applied inside the snapshot. */
  migrations: string[];
  /** Uncompressed SQLite database size in bytes. */
  rawBytes: number;
  /** Compressed zstd snapshot size in bytes. */
  compressedBytes: number;
}

/**
 * Builds a zstd-compressed catalog snapshot from `db` via `VACUUM INTO` to a temporary file and
 * streaming compression, then atomically renames it to `outputFile`. Metadata is read from the
 * vacuumed copy so it is always consistent with the snapshot's bytes.
 */
export async function buildSnapshot(
  db: CatalogDatabase,
  options: BuildSnapshotOptions,
): Promise<SnapshotMetadata> {
  const { compressionLevel = DEFAULT_SNAPSHOT_COMPRESSION_LEVEL, outputFile } = options;
  const directory = path.dirname(outputFile);
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const baseName = path.basename(outputFile);
  const rawFile = path.join(directory, `.${baseName}.${token}.raw.db`);
  const compressedTempFile = path.join(directory, `.${baseName}.${token}.zst.tmp`);
  let renamed = false;

  try {
    ensureCatalogMeta(db);
    vacuumInto(db, rawFile);

    const inspection = inspectIndexFile(rawFile);
    if (!inspection.meta) {
      throw new Error('Built snapshot is missing catalog_meta.');
    }
    const { size: rawBytes } = await stat(rawFile);

    await pipeline(
      createReadStream(rawFile),
      createZstdCompress({
        params: {
          [zlibConstants.ZSTD_c_compressionLevel]: compressionLevel,
        },
      }),
      createWriteStream(compressedTempFile),
    );

    await rename(compressedTempFile, outputFile);
    renamed = true;
    const { size: compressedBytes } = await stat(outputFile);

    return {
      changeNumber: inspection.meta.changeNumber,
      compressedBytes,
      epoch: inspection.meta.epoch,
      migrations: inspection.migrations.applied,
      minRetainedChangeNumber: inspection.meta.minRetainedChangeNumber,
      rawBytes,
      schemaVersion: inspection.meta.schemaVersion,
    };
  } finally {
    deleteSqliteFiles(rawFile);
    if (!renamed) {
      await rm(compressedTempFile, { force: true });
    }
  }
}

/**
 * Builds a compressed catalog snapshot directly from `catalogFile` on disk using a dedicated
 * snapshot connection, so `VACUUM INTO` takes only a WAL read snapshot without blocking writers.
 */
export async function buildSnapshotFromFile(
  catalogFile: string,
  options: BuildSnapshotOptions,
): Promise<SnapshotMetadata> {
  const database = openIndexForSnapshot(catalogFile);
  try {
    return await buildSnapshot(catalogDatabase(database), options);
  } finally {
    database.close();
  }
}
