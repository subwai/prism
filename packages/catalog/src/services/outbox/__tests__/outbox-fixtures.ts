import { spec } from '#__tests__/fixtures';
import type { OutboxFile, StandaloneCatalogFiles } from '#database/connections';
import { outboxFileBeside } from '#database/outbox/open';
import { prepareHostCatalog } from '#database/photo-index/open';
import type { HostChange } from '#repositories/outbox/notes';
import type { IdSeparator } from '#repositories/queries/library-paths';
import type { AddedFile, NoteSigner, OutboxEdit } from '#services/outbox/write-notes';
import { Catalog } from '#threads/client';
import type { ViewSpec } from '@prism/shared';
import { type FileIdentity, generateDeviceIdentity, hashTrashPlan } from '@prism/sync';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

const identity = generateDeviceIdentity({ commonName: 'laptop' });

/** This Mac, as it signs its notes. */
export const SIGNER: NoteSigner = {
  deviceId: 'laptop',
  privateKeyPem: identity.privateKeyPem,
  publicKeyDer: identity.publicKeyDer,
};

/**
 * A per-host catalog file and its outbox, in a folder of their own, as the host worker keeps them,
 * of a host whose catalog joins names with `idSeparator`.
 */
export function hostCatalogFiles(
  idSeparator: IdSeparator = '/',
): StandaloneCatalogFiles & { outbox: OutboxFile } {
  const folder = mkdtempSync(path.join(tmpdir(), 'outbox-'));
  onTestFinished(() => rmSync(folder, { force: true, recursive: true }));
  const file = path.join(folder, 'host-library.db');
  const prepared = prepareHostCatalog(file);
  return { ...prepared.files, outbox: { file: outboxFileBeside(file), idSeparator } };
}

/** A host connection's catalog of `files`, on this thread, closed when the test ends. */
export function openHostCatalog(files: StandaloneCatalogFiles): Catalog {
  const catalog = Catalog.inProcess(files, '/');
  onTestFinished(() => catalog.close());
  return catalog;
}

/** The file at `filePath` as this Mac saw it. */
export function seen(filePath: string): FileIdentity {
  return {
    afterOwnNote: null,
    contentFingerprint: null,
    fileIdHint: null,
    modifiedTimeMs: 1000,
    path: filePath,
    sizeBytes: 50,
  };
}

/** Stores a note of `edit` from this Mac. */
export function addNote(catalog: Catalog, edit: OutboxEdit) {
  return catalog.call('addNote', { edit, signer: SIGNER });
}

/** Where the host's catalog holds a change, one past what `catalog` holds now. */
export async function nextHostChange(catalog: Catalog): Promise<HostChange> {
  const meta = await catalog.call('catalogMeta');
  return { changeNumber: (meta?.changeNumber ?? 0) + 1, epoch: meta?.epoch ?? '' };
}

/** The rows a view of `overrides` shows as the catalog is now, closing the view after. */
export async function viewRows(catalog: Catalog, overrides: Partial<ViewSpec> = {}) {
  const viewId = `view-${Math.random()}`;
  const { version } = await catalog.call('openView', viewId, spec(overrides));
  const rows = (await catalog.call('viewRows', viewId, version, 0, 1000)) ?? [];
  await catalog.call('closeView', viewId);
  return rows;
}

/** The IDs a view of `overrides` shows. */
export async function viewIds(catalog: Catalog, overrides: Partial<ViewSpec> = {}) {
  return (await viewRows(catalog, overrides)).map(({ id }) => id);
}

/** A Trash note of the entries at `paths`, as the Trash dialog of the whole library plans it. */
export function trashEdit(paths: string[]): OutboxEdit {
  return {
    kind: 'trash',
    planHash: hashTrashPlan(paths),
    plannedEntries: paths.map((each) => seen(each)),
    scope: {
      decisions: {},
      defaults: { conflict: 'keep', empty: 'trash', inside: 'keep', leftover: 'keep' },
      depth: 'deep',
      filter: {},
      folderPath: '.',
      search: '',
    },
  };
}

/** A file added on this Mac into the folder at `folderPath`. */
export function addedFile(folderPath: string, fileName: string, modifiedMs = 5000): AddedFile {
  return {
    contentHash: 'sha256:0123456789abcdef',
    fileName,
    folderPath,
    kind: 'image',
    localPath: `/tmp/${fileName}`,
    modifiedMs,
    sizeBytes: 10,
  };
}
