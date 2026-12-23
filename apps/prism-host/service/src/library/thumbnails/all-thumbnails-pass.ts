import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import type { ThumbnailMaker } from '#library/thumbnails/thumbnail-maker';
import type { HostCatalogEntryRecord, MediaEntriesPage } from '#repositories/catalog-entries';
import { LIMITS } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';
import { debug, errorMessage, runAFewAtATime } from '@prism/shared';
import { setImmediate } from 'node:timers/promises';

const log = debug('host:all-thumbnails');

/** What the pass works with. */
export interface AllThumbnailsPassOptions {
  maker: ThumbnailMaker;
  /** Called as the pass starts or stops making thumbnails; see `isMaking`. */
  onMakingChanged: () => void;
  packedStore: PackedThumbnailStore;
  /**
   * The next photos and videos that changed after `position`, least recently changed first; `null`
   * for the first ones. See `readMediaEntriesPage`.
   */
  readPage: (position: MediaEntriesPage['end']) => MediaEntriesPage;
  /** Aborts as the library closes. */
  signal: AbortSignal;
  /** Settles once photos' details are read, which this waits for: sorting and filters need them. */
  whenDetailsRead: () => Promise<void>;
}

/** A photo or video without a stored thumbnail, and the key to store it under. */
interface EntryToMake {
  entry: HostCatalogEntryRecord;
  key: string;
}

/**
 * Makes the thumbnail of every photo and video that has none yet, in the background, while it is
 * turned on. A host doesn't need it: thumbnails are made when a client shows them. It makes a
 * library quicker to look through the first time, at the cost of reading every photo whole.
 *
 * It goes through the catalog in the order entries changed and remembers how far it got. So it
 * looks at each entry once, and once woken it only looks at what is new or changed since.
 */
export class AllThumbnailsPass {
  readonly #options: AllThumbnailsPassOptions;
  #isEnabled = false;
  #isMaking = false;
  #position: MediaEntriesPage['end'] = null;
  #waiting: EntryToMake[] = [];
  #woken = Promise.withResolvers<null>();

  constructor(options: AllThumbnailsPassOptions) {
    this.#options = options;
    options.signal.addEventListener('abort', () => this.wake(), { once: true });
    this.#run().catch((error: unknown) => {
      if (!options.signal.aborted) {
        log('stopped unexpectedly: %s', errorMessage(error));
      }
    });
  }

  /** Whether it is making thumbnails now, rather than turned off or done. */
  get isMaking(): boolean {
    return this.#isMaking;
  }

  /** Turns the pass on or off. Off, thumbnails being made are finished, and no more are started. */
  setEnabled(isEnabled: boolean): void {
    if (this.#isEnabled !== isEnabled) {
      this.#isEnabled = isEnabled;
      this.startOver();
    }
  }

  /** Looks for entries that are new or changed since it last looked. */
  wake(): void {
    this.#woken.resolve(null);
  }

  /** Looks at every entry again, as after the stored thumbnails were cleared. */
  startOver(): void {
    this.#position = null;
    this.#waiting = [];
    this.wake();
  }

  async #run(): Promise<void> {
    const { signal } = this.#options;
    while (!signal.aborted) {
      this.#woken = Promise.withResolvers();
      if (this.#isEnabled) {
        await runAFewAtATime({
          limit: LIMITS.thumbnail.background,
          run: (entryToMake) => this.#makeThumbnail(entryToMake),
          takeNext: () => this.#takeNext(),
        });
        this.#setMaking(false);
      }
      await this.#woken.promise;
    }
  }

  async #takeNext(): Promise<EntryToMake | null> {
    while (this.#waiting.length === 0) {
      await this.#options.whenDetailsRead();
      if (!this.#mayGoOn()) {
        return null;
      }
      const { end, entries } = this.#options.readPage(this.#position);
      if (entries.length === 0) {
        return null;
      }
      this.#position = end;
      this.#waiting = this.#withoutThumbnail(entries);
      // Lets requests be answered between pages: a library of 2M has thousands of them.
      await setImmediate();
    }
    if (!this.#mayGoOn()) {
      return null;
    }
    this.#setMaking(true);
    return this.#waiting.shift() ?? null;
  }

  #withoutThumbnail(entries: HostCatalogEntryRecord[]): EntryToMake[] {
    return entries.flatMap((entry) => {
      const key = entryThumbnailKey(entry);
      return key && !this.#options.packedStore.has(key) ? [{ entry, key }] : [];
    });
  }

  async #makeThumbnail({ entry, key }: EntryToMake): Promise<void> {
    try {
      await this.#options.maker.make({
        entryId: entry.id,
        key,
        priority: () => (this.#mayGoOn() ? 'background' : null),
      });
    } catch (error) {
      // Tried again when a client shows it, when its file changes, and when the host starts.
      if (this.#mayGoOn()) {
        log('no thumbnail for %s: %s', entry.id, errorMessage(error));
      }
    }
  }

  #mayGoOn(): boolean {
    return this.#isEnabled && !this.#options.signal.aborted;
  }

  #setMaking(isMaking: boolean): void {
    if (this.#isMaking !== isMaking) {
      this.#isMaking = isMaking;
      this.#options.onMakingChanged();
    }
  }
}
