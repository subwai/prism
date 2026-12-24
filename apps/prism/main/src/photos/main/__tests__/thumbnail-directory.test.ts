import type * as ThumbnailDirectoryModule from '#photos/main/thumbnail-directory';
import { COMMAND_CHANNEL } from '@prism/shared';
import type { BrowserWindow } from 'electron';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const clearThumbnailCache = vi.fn(() => Promise.resolve());
const getPath = vi.fn(() => '/tmp/prism-profile');
const thumbnailCache = vi.fn((directory: string) => ({ directory }));

let resetThumbnailCache: typeof ThumbnailDirectoryModule.resetThumbnailCache;
let THUMBNAIL_DIRECTORY_NAME: string;
let thumbnailDirectory: typeof ThumbnailDirectoryModule.thumbnailDirectory;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    app: { getPath },
  }));
  vi.doMock('@prism/media', () => ({
    clearThumbnailCache,
    thumbnailCache,
    upkeepThumbnailCache: vi.fn(() => Promise.resolve()),
  }));
  ({ resetThumbnailCache, THUMBNAIL_DIRECTORY_NAME, thumbnailDirectory } =
    await import('#photos/main/thumbnail-directory'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.doUnmock('@prism/media');
  vi.resetModules();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resetThumbnailCache', () => {
  test('clears the main thumbnail cache and asks the window to refresh', async () => {
    const send = vi.fn();
    const window = {
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as BrowserWindow;

    await resetThumbnailCache(window);

    expect(thumbnailDirectory()).toBe(path.join('/tmp/prism-profile', THUMBNAIL_DIRECTORY_NAME));
    expect(clearThumbnailCache).toHaveBeenCalledWith({
      directory: path.join('/tmp/prism-profile', THUMBNAIL_DIRECTORY_NAME),
    });
    expect(send).toHaveBeenCalledWith(COMMAND_CHANNEL, 'refresh');
  });

  test('does not send refresh if the window closed while the cache was clearing', async () => {
    const send = vi.fn();
    const window = {
      isDestroyed: () => true,
      webContents: { send },
    } as unknown as BrowserWindow;

    await resetThumbnailCache(window);

    expect(clearThumbnailCache).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
});
