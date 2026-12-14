import type { HostDatabase } from '#database/open';
import { FileHashCache } from '#notes/uploads/file-hash-cache';
import { type FilingLibrary, UploadFiler } from '#notes/uploads/upload-filer';
import { UploadStaging } from '#notes/uploads/upload-staging';
import { PRISM_UPLOADS } from '@prism/media';
import { debug, errorMessage } from '@prism/shared';
import path from 'node:path';

const log = debug('host:uploads');

/** How often staging is swept for uploads left too long: hourly, as they are kept for a day. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The uploads of a primary host's library: where they are staged, in `.prism-uploads` at the
 * library's root, and the filer that moves them into the library. Only a primary has one, as no
 * other host writes into its library.
 */
export class HostUploads {
  readonly staging: UploadStaging;
  readonly filer: UploadFiler;
  readonly #sweepTimer: NodeJS.Timeout;

  private constructor(staging: UploadStaging, filer: UploadFiler) {
    this.staging = staging;
    this.filer = filer;
    this.#sweepTimer = setInterval(() => {
      this.#sweep().catch(() => null);
    }, SWEEP_INTERVAL_MS);
    // A host that is stopping doesn't wait for the next sweep.
    this.#sweepTimer.unref();
  }

  /** Opens the uploads of `library`, first removing what was left in staging too long. */
  static async open(options: { db: HostDatabase; library: FilingLibrary }): Promise<HostUploads> {
    const staging = new UploadStaging({ folder: path.join(options.library.root, PRISM_UPLOADS) });
    const filer = new UploadFiler({
      db: options.db,
      hashCache: new FileHashCache(options.db),
      library: options.library,
      staging,
    });
    const uploads = new HostUploads(staging, filer);
    await uploads.#sweep();
    return uploads;
  }

  close(): void {
    clearInterval(this.#sweepTimer);
  }

  async #sweep(): Promise<void> {
    try {
      const removed = await this.staging.removeStale();
      if (removed > 0) {
        log('removed %d uploads left too long', removed);
      }
    } catch (error) {
      // The library may be offline; the next sweep tries again.
      log('sweeping uploads failed: %s', errorMessage(error));
    }
  }
}
