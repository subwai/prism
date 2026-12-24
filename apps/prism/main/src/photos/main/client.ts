import { LibraryWorkerClient } from '#photos/main/library-worker-client';
import type { WorkerMessage } from '#photos/messages';
import type { CatalogFiles } from '@prism/catalog';
import { THREAD_POOL_SIZE } from '@prism/media';
import {
  debug,
  errorMessage,
  Listeners,
  type PhotoBackend,
  type StillImageRequest,
} from '@prism/shared';
import { nativeImage, utilityProcess } from 'electron';
import path from 'node:path';

const logCalls = debug('main:calls');

/** The client of the photo worker, which opens one folder on this computer or a share. */
export class PhotoBackendClient extends LibraryWorkerClient<PhotoBackend> {
  private readonly forgottenListeners = new Listeners();

  /** `upgrading` is called if the worker upgrades the catalog before it opens the folder. */
  constructor(root: string, cacheDirectory: string, files: CatalogFiles, upgrading: () => void) {
    super({
      child: utilityProcess.fork(
        path.join(import.meta.dirname, 'photos-worker.js'),
        [root, cacheDirectory, files.index, files.ratings],
        {
          env: { ...process.env, UV_THREADPOOL_SIZE: String(THREAD_POOL_SIZE) },
          serviceName: 'Photo library',
        },
      ),
      closedMessage: 'Folder session closed.',
      log: logCalls,
      upgrading,
    });
  }

  /** Hears that the worker's catalog finished forgetting every photo's details. */
  onDetailsForgotten(listener: () => void): () => void {
    return this.forgottenListeners.add(listener);
  }

  protected override receive(message: WorkerMessage): void {
    switch (message.kind) {
      case 'stillImageRequest': {
        this.renderStillImage(message.stillImage);
        break;
      }
      case 'detailsForgotten': {
        this.forgottenListeners.tell();
        break;
      }
      default: {
        super.receive(message);
      }
    }
  }

  /**
   * A still image of a video from the system's own thumbnailer: Quick Look, or the Windows shell.
   */
  private async renderStillImage({
    id,
    source,
    width,
    height,
  }: StillImageRequest['stillImage']): Promise<void> {
    try {
      const image = await nativeImage.createThumbnailFromPath(source, { height, width });
      if (image.isEmpty()) {
        throw new Error('The file has no still image to show.');
      }
      this.send({
        kind: 'stillImageResponse',
        stillImage: { id, image: image.toPNG(), kind: 'image' },
      });
    } catch (error) {
      this.send({
        kind: 'stillImageResponse',
        stillImage: { error: errorMessage(error), id, kind: 'error' },
      });
    }
  }
}
