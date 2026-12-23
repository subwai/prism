import type { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostThumbnails } from '#library/thumbnails/host-thumbnails';
import type { CatalogMeta } from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import { OneAfterAnother } from '@prism/shared';

/**
 * Tells connected clients, and the thumbnails to make, when the catalog has changed, by comparing
 * its change number with the one it last saw.
 */
export class CatalogChangeNotifier {
  readonly #events: HostEventBroadcaster;
  readonly #library: PhotoLibrary;
  readonly #libraryId: string;
  readonly #thumbnails: HostThumbnails;
  readonly #queue = new OneAfterAnother();
  #meta: CatalogMeta | null;
  #hasStructuralChange = false;
  #closed = false;

  constructor(options: {
    events: HostEventBroadcaster;
    initialMeta: CatalogMeta | null;
    library: PhotoLibrary;
    libraryId: string;
    thumbnails: HostThumbnails;
  }) {
    this.#events = options.events;
    this.#library = options.library;
    this.#libraryId = options.libraryId;
    this.#meta = options.initialMeta;
    this.#thumbnails = options.thumbnails;
  }

  /** The catalog's epoch and change number, as last read. */
  get meta(): CatalogMeta | null {
    return this.#meta;
  }

  async readMeta(): Promise<CatalogMeta | null> {
    const meta = await this.#library.catalog.call('catalogMeta');
    if (meta) {
      this.#meta = meta;
    }
    return meta;
  }

  /**
   * Looks for a change once the checks before it are done. `isStructural` says that files or
   * folders may have come, gone or moved, and not only their details changed.
   */
  scheduleCheck(isStructural: boolean): void {
    if (this.#closed) {
      return;
    }
    this.#hasStructuralChange ||= isStructural;
    this.#queue.run(() => this.#check()).catch(() => null);
  }

  close(): void {
    this.#closed = true;
  }

  async #check(): Promise<void> {
    if (this.#closed) {
      return;
    }
    const previous = this.#meta;
    const current = await this.readMeta();
    if (!current || (previous && !isNewer(current, previous))) {
      return;
    }
    const detailsOnly = !this.#hasStructuralChange;
    this.#hasStructuralChange = false;
    this.#thumbnails.catalogChanged();
    this.#events.notifyCatalogChanged({
      catalogEpoch: current.epoch,
      detailsOnly,
      latestChangeNumber: current.changeNumber,
      libraryId: this.#libraryId,
    });
  }
}

/** Whether `current` is a new catalog, or the same one with changes since `previous`. */
function isNewer(current: CatalogMeta, previous: CatalogMeta): boolean {
  return current.epoch !== previous.epoch || current.changeNumber > previous.changeNumber;
}
