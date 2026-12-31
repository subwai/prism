import { besideFile, moveWithSidecar } from '#disk/move-with-sidecar';
import {
  libraryPathOf,
  MANIFEST,
  type PrismTrashManifest,
  saveManifest,
} from '#disk/trash/batch-manifest';
import type { LandedInTrash } from '#disk/trash/entry-moves';
import {
  batchName,
  claimFreeBatchFolder,
  dropEmptyBatch,
  volumeTopOf,
} from '#disk/trash/prism-trash';
import { PRISM_TRASH } from '@prism/media';
import type { TrashedView } from '@prism/shared';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

// The manifest is saved after this many items, or once this long has passed since the last save,
// whichever comes first, and at the end of the run. Saving after each item rewrote the whole
// growing list every time: a run of 10k items wrote it 10k times, the last ones about 1 MB each,
// to the share.
const SAVE_EVERY_ITEMS = 100;
const SAVE_EVERY_MS = 1000;

/** A run a batch is made for: when it began, its clock, and the view it was of. */
interface BatchRun {
  /** When the run began, which names the batch. */
  date?: Date;
  /** Tells the time for when to save the manifest. */
  now?: () => number;
  /** The view the run was of, its folder a real path. */
  view?: TrashedView;
}

/**
 * A batch of Prism's Trash for one run, which items move into by renames on their own volume:
 * instant, even for thousands, as a share with no Trash of its own needs. Each keeps its path
 * from the top of the volume, and the manifest records where it came from. Items moved since its
 * last save are still found by their place in the batch; see `itemsOf` in `batch-manifest.ts`.
 */
export class PrismTrashBatch {
  private readonly items: PrismTrashManifest['items'] = [];
  /** The folders made in the batch this run, so each is made once. */
  private readonly madeFolders = new Set<string>();
  private savedCount = 0;
  /** Whether each item is saved as it moves, from when the app began to quit. */
  private savesEachItem = false;
  private savedAtMs: number;

  private constructor(
    readonly dir: string,
    private readonly top: string,
    private readonly manifest: Omit<PrismTrashManifest, 'items'>,
    private readonly now: () => number,
  ) {
    this.savedAtMs = now();
  }

  /**
   * A new batch in the Trash at the top of the volume `library` is on, or of `top`, for a run
   * begun at `date` of `view`, whose folder is a path on that volume. `now` tells the time for
   * when to save the manifest. Its manifest is version 1, as older Prism builds read it there.
   */
  static async open(
    library: string,
    { top, ...run }: { top?: string } & BatchRun = {},
  ): Promise<PrismTrashBatch> {
    const root = await realpath(top ?? (await volumeTopOf(library)));
    return PrismTrashBatch.start(root, { library, top: root, trashedAt: '', version: 1 }, run);
  }

  /**
   * A new batch in the Trash inside the library at `root`, a real path, as a host keeps it and a
   * share with a library ID file does, for a run as `open` takes. Its items keep their entry IDs as
   * their places, and its manifest is version 2, by library paths only.
   */
  static openInLibrary(root: string, run: BatchRun = {}): Promise<PrismTrashBatch> {
    return PrismTrashBatch.start(root, { top: root, trashedAt: '', version: 2 }, run);
  }

  /** Makes the batch's folder in the Trash at `kept.top`, with what its manifest records. */
  private static async start(
    root: string,
    kept: Omit<PrismTrashManifest, 'items'>,
    { date = new Date(), now = Date.now, view }: BatchRun,
  ): Promise<PrismTrashBatch> {
    // Runs a second apart get batches of their own.
    const dir = await claimFreeBatchFolder(path.join(root, PRISM_TRASH), batchName(date), (free) =>
      mkdir(free),
    );
    const manifest = {
      ...kept,
      trashedAt: date.toISOString(),
      // Real paths, as the library's are, so items keep their place under the top.
      ...(view && {
        view: { ...view, folder: path.relative(root, await realpath(view.folder)) },
      }),
    };
    return new PrismTrashBatch(dir, root, manifest, now);
  }

  /**
   * Moves `file` into the batch; resolves with where it is there. Its folder must be given by
   * its real path, as the top's is and as `locateEntry` finds it, so it keeps its place under
   * the top. The item itself is not followed if it is a link.
   */
  async put(file: string): Promise<string> {
    const { landed } = await this.putWithSidecar(file, null);
    return landed;
  }

  /**
   * Moves `file` into the batch as `put` does, and with it the sidecar beside it called
   * `sidecarName`, if it has one. If the sidecar can't go, neither does the photo.
   */
  async putWithSidecar(file: string, sidecarName: string | null): Promise<LandedInTrash> {
    const at = path.relative(this.top, file);
    // The batch's manifest is saved over whatever has its name.
    if (at === MANIFEST) {
      throw new Error(
        `Prism’s Trash keeps its record as “${MANIFEST}”, so one at the top can’t go into it.`,
      );
    }
    if (this.manifest.version === 2) {
      // Checked before it moves, as the manifest can't record it by library path afterwards.
      libraryPathOf(at);
    }
    const landed = path.join(this.dir, at);
    await this.makeFolder(path.dirname(landed));
    const sidecar =
      sidecarName === null
        ? null
        : { from: besideFile(file, sidecarName), to: besideFile(landed, sidecarName) };
    const hasSidecar = await moveWithSidecar({ from: file, to: landed }, sidecar);
    this.items.push({
      at,
      from: file,
      ...(hasSidecar && sidecarName !== null && { sidecarName }),
    });
    if (
      this.savesEachItem ||
      this.items.length - this.savedCount >= SAVE_EVERY_ITEMS ||
      this.isSaveDue()
    ) {
      await this.save();
    }
    return { landed, sidecarLanded: hasSidecar && sidecar ? sidecar.to : null };
  }

  /**
   * Saves what the manifest does not have yet, and from then on each item as it moves: as the run
   * ends, however it ends, and as the app quits, so all the worker moved before it stops is in
   * the manifest.
   */
  async keepSaved(): Promise<void> {
    this.savesEachItem = true;
    if (this.items.length > this.savedCount) {
      await this.save();
    }
  }

  /** Makes `folder` in the batch, unless this run made it already. */
  private async makeFolder(folder: string) {
    if (!this.madeFolders.has(folder)) {
      await mkdir(folder, { recursive: true });
      this.madeFolders.add(folder);
    }
  }

  private isSaveDue() {
    return this.now() - this.savedAtMs >= SAVE_EVERY_MS;
  }

  private async save() {
    const count = this.items.length;
    await saveManifest(this.dir, { ...this.manifest, items: this.items.slice(0, count) });
    this.savedCount = count;
    this.savedAtMs = this.now();
  }

  /** Takes the batch away if it is empty: nothing went, or everything came back. */
  async dropIfEmpty() {
    await dropEmptyBatch(this.dir);
  }
}
