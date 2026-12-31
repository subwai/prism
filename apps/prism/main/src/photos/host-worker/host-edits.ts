import { copyAddedFile } from '#photos/host-worker/added-files';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { HostViews } from '#photos/host-worker/views';
import { PLAN_CHANGED } from '#photos/plan-changed';
import { requireEntryId } from '#photos/validate';
import type { NoteSigner, OutboxEdit } from '@prism/catalog';
import { ENTRY_GONE, requireName } from '@prism/library';
import { mediaKind } from '@prism/media';
import {
  type AddFilesResult,
  type FolderChange,
  joinEntryId,
  LIBRARY_FOLDER_ID,
  type PhotoEntry,
  type PhotoFilter,
  type Rating,
  ratingRefusal,
  type SetAsideEdit,
  type TrashChoices,
  type TrashEntry,
  type TrashPlan,
  type TrashRunSummary,
  type ViewSpec,
} from '@prism/shared';
import {
  type FileIdentity,
  hashTrashPlan,
  MAX_TRASH_PLAN_ENTRIES,
  type TrashScope,
} from '@prism/sync';
import { rm } from 'node:fs/promises';
import path from 'node:path';

/** What edits in a host library work with. */
export interface HostEditsOptions {
  /** Why this Mac can't edit the library now, or `null` if it can; see `hostReadOnlyReason`. */
  readOnlyReason: () => string | null;
  catalogStore: HostCatalogStore;
  views: HostViews;
  /** How this computer signs its notes; read once, when the first edit is made. */
  readSigner: () => Promise<NoteSigner>;
  /** Told when the outbox changed, such as a note gone in, so it is sent and counted soon. */
  onOutboxChanged: () => void;
  /** Where added files wait until the primary host has filed them; see `addedFilesFolderBeside`. */
  addedFilesFolder: string;
}

/**
 * Where `entry` is in the library as this Mac shows it. A rename waiting in the outbox keeps the
 * entry's ID until the catalog catches up, but shows its new name, and a later note names the
 * file where the host will have it by then.
 */
function pathShownFor(entry: PhotoEntry): string {
  return entry.id === LIBRARY_FOLDER_ID ? entry.id : joinEntryId(entry.parentId, entry.name);
}

/** The file `entry` names, as this Mac's catalog has it; see `FileIdentity`. */
function fileIdentityOf(entry: PhotoEntry): FileIdentity {
  return {
    // The host matches a file by what it saw last; it doesn't need the note before.
    afterOwnNote: null,
    contentFingerprint: null,
    fileIdHint: null,
    modifiedTimeMs: entry.metadata?.modifiedMs ?? 0,
    path: pathShownFor(entry),
    sizeBytes: entry.metadata?.size ?? 0,
  };
}

/** A Trash entry as the file identity a Trash note plans; folders have no size of their own. */
function plannedEntryOf(entry: TrashEntry | undefined, entryPath: string): FileIdentity {
  return {
    afterOwnNote: null,
    contentFingerprint: null,
    fileIdHint: null,
    modifiedTimeMs: entry?.modifiedMs ?? 0,
    path: entryPath,
    sizeBytes: entry?.size ?? 0,
  };
}

/** The filter fields that hold values; empty ones let everything through either way. */
function chosenFilters(filter: PhotoFilter): TrashScope['filter'] {
  return Object.fromEntries(Object.entries(filter).filter(([, values]) => values.length > 0));
}

/** A Trash note of what `plan` sends to the Trash from the view of `spec`, as `choices` decide. */
function trashEditOf(options: { plan: TrashPlan; spec: ViewSpec; choices: TrashChoices }) {
  const { plan, spec, choices } = options;
  if (plan.targets.length > MAX_TRASH_PLAN_ENTRIES) {
    throw new Error(
      `A host takes at most ${MAX_TRASH_PLAN_ENTRIES.toLocaleString()} items to the Trash at once.`,
    );
  }
  const entries = new Map(
    plan.groups.flatMap((group) => group.rows.map((row) => [row.entry.id, row.entry] as const)),
  );
  const edit: OutboxEdit = {
    kind: 'trash',
    planHash: hashTrashPlan(plan.targets),
    plannedEntries: plan.targets.map((target) => plannedEntryOf(entries.get(target), target)),
    scope: {
      decisions: choices.decisions,
      defaults: choices.defaults,
      depth: choices.depth,
      filter: chosenFilters(spec.filter),
      folderPath: spec.directoryId,
      search: spec.search,
    },
  };
  return edit;
}

/**
 * Edits in a library opened from a Prism Host. None touches a file: each becomes a signed note in
 * the outbox beside the catalog, which shows it at once, and the outbox sync sends it to the
 * primary host, which applies it.
 */
export class HostEdits {
  readonly #options: HostEditsOptions;
  #signer: Promise<NoteSigner> | null = null;

  constructor(options: HostEditsOptions) {
    this.#options = options;
  }

  /** Rates the photo, video or folder `entryId`, or clears its rating. */
  async rate(entryId: string, rating: Rating | null): Promise<PhotoEntry> {
    this.#requireEditing();
    const entry = await this.#entryAt(entryId);
    const refusal = ratingRefusal(entry);
    if (refusal) {
      throw new Error(refusal);
    }
    await this.#addNote(
      entry.kind === 'directory'
        ? { folder: { fileIdHint: null, path: pathShownFor(entry) }, kind: 'rate-folder', rating }
        : { file: fileIdentityOf(entry), kind: 'rate-file', rating },
    );
    return this.#entryAt(entryId);
  }

  /**
   * Renames `entryId` within its folder. The entry keeps its ID until the catalog catches up with
   * the host, so no folder changes for the window to apply: views and the tree read the new name
   * through the outbox.
   */
  async rename(
    entryId: string,
    name: string,
  ): Promise<{ entry: PhotoEntry; changes: FolderChange[] }> {
    this.#requireEditing();
    requireName(name);
    if (entryId === LIBRARY_FOLDER_ID) {
      throw new Error('The open folder can’t be renamed here.');
    }
    const entry = await this.#entryAt(entryId);
    if (entry.name !== name) {
      await this.#addNote(
        entry.kind === 'directory'
          ? {
              folder: { fileIdHint: null, path: pathShownFor(entry) },
              kind: 'rename-folder',
              newName: name,
            }
          : { file: fileIdentityOf(entry), kind: 'rename-file', newName: name },
      );
    }
    return { changes: [], entry: await this.#entryAt(entryId) };
  }

  /**
   * Sends what the view `viewId` shows at `version` to the Trash, as `choices` decide: one note
   * that records the scope and every entry it planned. The host plans it again and sets it aside
   * if the plan has changed. Its run can't be undone from here, so it has no run ID.
   */
  async trashView(
    viewId: string,
    version: number,
    choices: TrashChoices,
  ): Promise<TrashRunSummary> {
    this.#requireEditing();
    const { views } = this.#options;
    const plan = await views.trashPlan(viewId, version, choices);
    if (!plan) {
      throw new Error(PLAN_CHANGED);
    }
    await this.#addNote(trashEditOf({ choices, plan, spec: views.specOf(viewId) }));
    return {
      destination: 'prism',
      moved: 0,
      runId: null,
      skipped: 0,
      trashed: plan.targets.length,
    };
  }

  /**
   * Adds the photos and videos at `sourcePaths`, files on this Mac, into the folder `folderId`.
   * Each is copied into the added-files folder and hashed on the way, and its add note stored, so
   * it shows at once where it will go; it uploads once the primary host can be reached.
   */
  async addFiles(folderId: string, sourcePaths: string[]): Promise<AddFilesResult> {
    this.#requireEditing();
    const folderPath = await this.#folderPathOf(folderId);
    const signer = await this.#readSigner();
    const result: AddFilesResult = { added: 0, skipped: [] };
    for (const sourcePath of sourcePaths) {
      const fileName = path.basename(sourcePath);
      const kind = mediaKind(fileName);
      if (!kind) {
        result.skipped.push(fileName);
        continue;
      }
      requireName(fileName);
      const copied = await copyAddedFile(sourcePath, this.#options.addedFilesFolder);
      try {
        await this.#options.catalogStore.withCatalog((catalog) =>
          catalog.call('addFile', {
            file: { ...copied, fileName, folderPath, kind },
            signer,
          }),
        );
      } catch (error) {
        await rm(copied.localPath, { force: true }).catch(() => null);
        throw error;
      }
      result.added += 1;
      this.#options.onOutboxChanged();
    }
    return result;
  }

  /** The edits the primary host set aside that the user hasn't dismissed, oldest first. */
  setAsideEdits(): Promise<SetAsideEdit[]> {
    return this.#options.catalogStore.withCatalog((catalog) => catalog.call('setAsideNotes'));
  }

  /** Forgets the set-aside edits `opIds`, once the user has read them. */
  async dismissSetAsideEdits(opIds: string[]): Promise<void> {
    await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('dismissSetAsideNotes', opIds),
    );
    this.#options.onOutboxChanged();
  }

  /** Where the folder `folderId` is, as this Mac shows it; the library's own folder is `.`. */
  async #folderPathOf(folderId: string): Promise<string> {
    if (folderId === LIBRARY_FOLDER_ID) {
      return LIBRARY_FOLDER_ID;
    }
    const folder = await this.#entryAt(folderId);
    if (folder.kind !== 'directory') {
      throw new Error('Photos can only be added to a folder.');
    }
    return pathShownFor(folder);
  }

  /** Throws why this Mac can't edit the library, if it can't. */
  #requireEditing(): void {
    const reason = this.#options.readOnlyReason();
    if (reason !== null) {
      throw new Error(reason);
    }
  }

  async #entryAt(entryId: string): Promise<PhotoEntry> {
    requireEntryId(entryId);
    const entry = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('entryAt', entryId),
    );
    if (!entry) {
      throw new Error(ENTRY_GONE);
    }
    return entry;
  }

  #readSigner(): Promise<NoteSigner> {
    this.#signer ??= this.#options.readSigner().catch((error: unknown) => {
      // Read it again at the next edit, rather than failing every edit after one bad read.
      this.#signer = null;
      throw error;
    });
    return this.#signer;
  }

  async #addNote(edit: OutboxEdit): Promise<void> {
    const signer = await this.#readSigner();
    await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('addNote', { edit, signer }),
    );
    this.#options.onOutboxChanged();
  }
}
