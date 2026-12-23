import { fileAsListed } from '#library/listed-photo-file';
import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import type { AdoptedPhoto, HandOverAdoption, PhotoFile, UnreadPhoto } from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import { openPackedThumbnailStore, type PackedThumbnailStore } from '@prism/media';
import { OneAfterAnother } from '@prism/shared';
import type { HandOverPage } from '@prism/sync';
import { rm } from 'node:fs/promises';

// The host's side of a hand-over from a Mac's catalog of the share: it keeps each page, and its
// details pass adopts the details of each file its own walk lists the same. The thumbnails that
// came with a page wait in a pack of their own until their files are adopted, so none that
// nothing adopts is left in the library's pack for good: one whose file changed is dropped as
// soon as its row goes, and the whole pack once no handed-over file waits, as after the monthly
// prune or when another hand-over starts over. Its steps run one after another, so a page's
// thumbnails are never dropped while its rows are being kept.

/** What the intake works with. */
export interface HandOverIntakeSources {
  library: PhotoLibrary;
  /** The library's pack, where an adopted thumbnail is kept under its file's key here. */
  packedStore: PackedThumbnailStore;
  /** Where handed-over thumbnails wait, in a pack of their own, until their files are adopted. */
  directory: string;
  onDetailsWritten?: () => void;
  onThumbnailPacked?: () => void;
}

const NOTHING_ADOPTED: HandOverAdoption = { adopted: [], leftThumbnails: [] };

/** Takes hand-overs from Macs' catalogs into the host's library. */
export class HandOverIntake {
  readonly #sources: HandOverIntakeSources;
  readonly #steps = new OneAfterAnother();
  /** The pack of waiting thumbnails, opened when first needed; `null` while closed. */
  #waiting: PackedThumbnailStore | null = null;

  constructor(sources: HandOverIntakeSources) {
    this.#sources = sources;
    sources.library.signal.addEventListener('abort', () => this.close(), { once: true });
  }

  /** Keeps a page: its thumbnails in the waiting pack, its details in the catalog. */
  keepPage(page: HandOverPage): Promise<void> {
    return this.#steps.run(async () => {
      const { catalog } = this.#sources.library;
      // The catalog drops what another hand-over left as it keeps this one's first page.
      if ((await catalog.call('handOverState')).handOverId !== page.handOverId) {
        await this.#dropWaitingThumbnails();
      }
      await this.#keepThumbnails(page);
      await catalog.call('keepHandOverPage', {
        detailsFormat: page.detailsFormat,
        files: page.files.map((file) => ({
          exif: file.details,
          modifiedMs: file.modifiedTimeMs,
          path: file.path,
          size: file.sizeBytes,
          thumbnailKey: file.thumbnail?.key ?? null,
        })),
        handOverId: page.handOverId,
        isLast: page.isLast,
        resumeFrom: page.resumeFrom,
      });
    });
  }

  /**
   * Of `photos`, those a hand-over didn't bring. The catalog adopts the details it brought of the
   * same files, and each thumbnail that came with them moves to the key its file has here. A photo
   * adopted without a thumbnail gets one when a client asks.
   */
  withoutHandedOver(photos: UnreadPhoto[]): Promise<UnreadPhoto[]> {
    return this.#steps.run(async () => {
      const { catalog, root } = this.#sources.library;
      const files = photos
        .map((photo) => fileAsListed(root, photo))
        .filter((file) => file !== null);
      const { adopted, leftThumbnails } = await catalog
        .call('adoptHandedOver', files)
        .catch(() => NOTHING_ADOPTED);
      if (leftThumbnails.length > 0) {
        const waiting = await this.#waitingPack();
        for (const key of leftThumbnails) {
          await waiting.delete(key);
        }
      }
      if (adopted.length === 0) {
        return photos;
      }
      await this.#moveThumbnails(adopted, files);
      this.#sources.onDetailsWritten?.();
      const adoptedIds = new Set(adopted.map(({ id }) => id));
      return photos.filter((photo) => !adoptedIds.has(photo.id));
    });
  }

  /**
   * Drops the hand-overs that went quiet a month ago, and the waiting pack once no handed-over
   * file waits. The details pass asks each time it runs out of photos to read.
   */
  reclaim(): Promise<void> {
    return this.#steps.run(async () => {
      const waitingFiles = await this.#sources.library.catalog
        .call('pruneHandOvers')
        .catch(() => null);
      if (waitingFiles === 0) {
        await this.#dropWaitingThumbnails();
      }
    });
  }

  /** Closes the waiting pack, as the library closes. */
  close(): Promise<void> {
    return this.#steps.run(async () => {
      await this.#waiting?.close();
      this.#waiting = null;
    });
  }

  /** Keeps the page's thumbnails under the keys the Mac kept them under, until each is adopted. */
  async #keepThumbnails(page: HandOverPage): Promise<void> {
    if (!page.files.some((file) => file.thumbnail)) {
      return;
    }
    const waiting = await this.#waitingPack();
    for (const { thumbnail } of page.files) {
      if (thumbnail && !waiting.has(thumbnail.key)) {
        await waiting.put(thumbnail.key, Buffer.from(thumbnail.bytes, 'base64'));
      }
    }
  }

  /** Keeps each adopted photo's thumbnail under the key of its file here, rather than the Mac's. */
  async #moveThumbnails(adopted: AdoptedPhoto[], files: PhotoFile[]): Promise<void> {
    const { packedStore } = this.#sources;
    const byId = new Map(files.map((file) => [file.id, file]));
    for (const { id, thumbnailKey } of adopted) {
      const file = byId.get(id);
      const key = file && entryThumbnailKey(file);
      if (thumbnailKey === null || !key) {
        continue;
      }
      const waiting = await this.#waitingPack();
      const bytes = await waiting.get(thumbnailKey).catch(() => null);
      if (bytes && !packedStore.has(key)) {
        await packedStore.put(key, bytes);
        this.#sources.onThumbnailPacked?.();
      }
      await waiting.delete(thumbnailKey).catch(() => false);
    }
  }

  /** The pack of waiting thumbnails, opened if it isn't, as after the host started again. */
  async #waitingPack(): Promise<PackedThumbnailStore> {
    this.#waiting ??= await openPackedThumbnailStore(this.#sources.directory);
    return this.#waiting;
  }

  /** Drops every waiting thumbnail, with the pack that holds them. */
  async #dropWaitingThumbnails(): Promise<void> {
    await this.#waiting?.close();
    this.#waiting = null;
    await rm(this.#sources.directory, { force: true, recursive: true });
  }
}
