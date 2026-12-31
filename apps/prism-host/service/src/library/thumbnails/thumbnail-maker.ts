import { renderVideoThumbnail } from '#library/thumbnails/render-video-thumbnail';
import { wantedAdjustments } from '#library/wanted-adjustments';
import type { CurrentPriority, PhotoLibrary, Priority } from '@prism/library';
import {
  mediaKind,
  type PackedThumbnailStore,
  readPhotoOnce,
  type VideoStillOptions,
} from '@prism/media';

/** What the thumbnail maker works with. */
export interface ThumbnailMakerOptions {
  /** Which ffmpeg takes the still images of videos. */
  ffmpeg?: VideoStillOptions;
  library: PhotoLibrary;
  /** Called each time a thumbnail was made and stored. */
  onThumbnailPacked?: () => void;
  packedStore: PackedThumbnailStore;
}

/** A thumbnail to make. */
export interface WantedThumbnail {
  /** The photo's or video's path inside the library. */
  entryId: string;
  /** Names the edits it shows; `null` or left out without any. */
  adjustmentsHash?: string | null;
  /** The key to store it under; see `entryThumbnailKey`. */
  key: string;
  /** How much it matters now, or `null` once nothing wants it any more. */
  priority: CurrentPriority;
}

/**
 * Makes the thumbnails of the library's photos and videos, and stores them.
 *
 * Everyone who wants one goes through here, and those who want the same one share the work. One
 * nothing wants any more is dropped only while it still waits its turn. Once its file is being
 * read it is always finished and stored, even if the client that asked has scrolled on: that
 * client often asks for it again a moment later, in a new request that joins the same work, and
 * stopping the work would fail the new request too.
 */
export class ThumbnailMaker {
  readonly #options: ThumbnailMakerOptions;

  constructor(options: ThumbnailMakerOptions) {
    this.#options = options;
  }

  /**
   * Returns the thumbnail once it is made, or already stored. It waits while the library's disk
   * is offline. Rejects with `NoLongerWantedError` if it was dropped, or with what went wrong if
   * the file can't be read.
   */
  make(wanted: WantedThumbnail): Promise<Uint8Array> {
    const { key, priority } = wanted;
    const { library, onThumbnailPacked, packedStore } = this.#options;
    return library.scheduler.run('thumbnail', key, priority, async (signal, currentPriority) => {
      // It may have been stored while this waited its turn.
      const stored = await packedStore.get(key);
      if (stored) {
        return stored;
      }
      // The file is read by now, so it is decoded even if nothing wants it any more.
      const decodePriority = (): Priority =>
        currentPriority() === 'visible' ? 'visible' : 'ahead';
      const thumbnail = await this.#render(wanted, decodePriority, signal);
      await packedStore.put(key, thumbnail);
      onThumbnailPacked?.();
      return thumbnail;
    });
  }

  async #render(
    { adjustmentsHash, entryId }: WantedThumbnail,
    decodePriority: CurrentPriority,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const { ffmpeg, library } = this.#options;
    const file = await library.resolve(entryId);
    const inDecodeSlot = <Value>(decode: () => Promise<Value>): Promise<Value> =>
      library.scheduler.run('decode', `thumbnail:${entryId}`, decodePriority, decode);
    if (mediaKind(entryId) === 'video') {
      return await inDecodeSlot(() => renderVideoThumbnail(file, signal, ffmpeg));
    }
    const adjustments = await wantedAdjustments(library, entryId, adjustmentsHash);
    const read = await readPhotoOnce(file, { adjustments, decodeSlot: inDecodeSlot, signal });
    return read.thumbnail;
  }
}
