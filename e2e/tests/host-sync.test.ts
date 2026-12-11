import { keepLog } from '#support/evidence';
import { freshApp, test } from '#support/fixtures';
import { VIDEO } from '#support/global-setup';
import {
  createTempHostLibrary,
  type SpawnedPrismHost,
  startSpawnedHost,
} from '#support/prism-host';
import type { Page, Response as PlaywrightResponse } from 'playwright-core';
import { describe, expect } from 'vitest';

const HOST_NAME = 'Smoke Test Host';
const LIBRARY_NAME = 'Family Photos';
const SUBFOLDER_NAME = 'Trips';
const SUBFOLDER_PHOTO = 'trip-photo.jpg';
const ROOT_PHOTOS = ['landscape.jpg', 'portrait.jpg', 'small.jpg'] as const;
const LANDSCAPE_NATURAL_WIDTH = 4000;
const SCREEN_PREVIEW_MAX_WIDTH = 2560;
const VIDEO_SEEK_SECONDS = 5;
const SYNC_TIMEOUT = { timeout: 20_000 };

/** Pairs the desktop app with the spawned host through the start screen's manual address flow. */
async function pairWithHost(page: Page, host: SpawnedPrismHost): Promise<void> {
  await page.getByRole('button', { name: 'Connect by address…' }).click();
  await page.getByRole('heading', { name: 'Pair with a Prism Host' }).waitFor();
  await page.getByLabel('Host address').fill(host.host);
  await page.getByLabel('Port').fill(String(host.port));
  await page.getByLabel('One-time pairing code').fill(host.setupCode);
  await page.getByRole('button', { name: 'Pair host' }).click();
}

/** Walks the owner folder picker dialog to select `libraryName` inside the allowed browse root. */
async function pickHostLibraryFolder(
  page: Page,
  hostName: string,
  rootLabel: string,
  libraryName: string,
): Promise<void> {
  await page.getByRole('heading', { name: `Choose library folder on ${hostName}` }).waitFor();
  const folderList = page.getByRole('list', { name: 'Folders on host' });
  await folderList.getByRole('button', { name: rootLabel }).waitFor();
  await folderList.getByRole('button', { name: 'Open' }).first().click();

  const libraryButton = folderList.getByRole('button', { name: libraryName });
  await libraryButton.waitFor();
  await libraryButton.click();
  await expect.poll(() => libraryButton.getAttribute('aria-pressed')).toBe('true');

  await page.getByRole('button', { name: 'Use this folder' }).click();
}

/** Polls until the gallery tile for `entryName` decodes a non-empty thumbnail image. */
async function waitForThumbnailLoaded(page: Page, entryName: string): Promise<void> {
  const image = page.getByRole('option', { name: entryName }).locator('img');
  await image.waitFor(SYNC_TIMEOUT);
  await expect
    .poll(
      () => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
      SYNC_TIMEOUT,
    )
    .toBe(true);
}

/**
 * Opens `landscape.jpg` in the viewer, checks that fit-to-screen loads the fast `media://preview/`
 * stream first, then zooms to actual size and checks the seamless upgrade to `media://original/`.
 */
async function verifyPhotoPreviewAndZoom(page: Page): Promise<void> {
  await page.getByRole('option', { name: 'landscape.jpg' }).click();
  await page.keyboard.press('Space');

  const viewer = page.getByRole('region', { name: 'Image preview' });
  const image = viewer.getByRole('img', { name: 'landscape.jpg' });
  await image.waitFor({ state: 'visible', timeout: SYNC_TIMEOUT.timeout });

  await expect
    .poll(
      () =>
        image.evaluate((el: HTMLImageElement) => ({
          complete: el.complete,
          naturalWidth: el.naturalWidth,
          src: el.currentSrc || el.src,
        })),
      SYNC_TIMEOUT,
    )
    .toMatchObject({
      complete: true,
      naturalWidth: SCREEN_PREVIEW_MAX_WIDTH,
      src: expect.stringMatching(/^media:\/\/preview\//u),
    });

  // Shift+F runs the `actualSize` viewer command, upgrading a host photo to its full original.
  await page.keyboard.press('Shift+F');

  await expect
    .poll(
      () =>
        image.evaluate((el: HTMLImageElement) => ({
          complete: el.complete,
          naturalWidth: el.naturalWidth,
          src: el.currentSrc || el.src,
        })),
      SYNC_TIMEOUT,
    )
    .toMatchObject({
      complete: true,
      naturalWidth: LANDSCAPE_NATURAL_WIDTH,
      src: expect.stringMatching(/^media:\/\/original\//u),
    });

  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
}

/**
 * Opens `clip.mp4` in the viewer and verifies `<video>` loads and seeks over `media://original/`
 * using HTTP 206 byte-range responses without violating the window's Content Security Policy.
 */
async function verifyVideoRangeStreaming(page: Page): Promise<void> {
  const videoResponses: {
    acceptRanges: string | null;
    contentRange: string | null;
    status: number;
  }[] = [];
  const onResponse = (response: PlaywrightResponse) => {
    if (response.url().startsWith('media://original/') && response.url().includes(VIDEO)) {
      videoResponses.push({
        acceptRanges: response.headers()['accept-ranges'] ?? null,
        contentRange: response.headers()['content-range'] ?? null,
        status: response.status(),
      });
    }
  };
  page.on('response', onResponse);

  try {
    await page.getByRole('option', { name: VIDEO }).click();
    await page.keyboard.press('Space');

    const viewer = page.getByRole('region', { name: 'Image preview' });
    const video = viewer.locator(`video[aria-label="${VIDEO}"]`);
    await video.waitFor({ state: 'visible', timeout: SYNC_TIMEOUT.timeout });

    await expect
      .poll(
        () =>
          video.evaluate((el: HTMLVideoElement) => ({
            error: el.error?.message ?? null,
            readyState: el.readyState,
            seekableEnd: el.seekable.length > 0 ? el.seekable.end(0) : 0,
            src: el.currentSrc || el.src,
            videoWidth: el.videoWidth,
          })),
        SYNC_TIMEOUT,
      )
      .toMatchObject({
        error: null,
        src: expect.stringMatching(/^media:\/\/original\//u),
      });

    await expect
      .poll(
        () =>
          video.evaluate(
            (el: HTMLVideoElement, seconds: number) =>
              el.error === null &&
              el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
              el.videoWidth > 0 &&
              el.seekable.length > 0 &&
              el.seekable.end(0) > seconds,
            VIDEO_SEEK_SECONDS,
          ),
        SYNC_TIMEOUT,
      )
      .toBe(true);

    // Seeking forces Chromium's media pipeline to use byte-range offsets cleanly.
    await video.evaluate((el: HTMLVideoElement, seconds: number) => {
      el.currentTime = seconds;
    }, VIDEO_SEEK_SECONDS);

    await expect
      .poll(
        () =>
          video.evaluate(
            (el: HTMLVideoElement, seconds: number) =>
              el.error === null &&
              !el.seeking &&
              el.currentTime >= seconds - 0.5 &&
              el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
            VIDEO_SEEK_SECONDS,
          ),
        SYNC_TIMEOUT,
      )
      .toBe(true);

    expect(
      videoResponses.some(
        (res) =>
          res.status === 206 &&
          res.acceptRanges === 'bytes' &&
          typeof res.contentRange === 'string' &&
          /^bytes \d+-\d+\/\d+$/u.test(res.contentRange),
      ),
    ).toBe(true);

    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
  } finally {
    page.off('response', onResponse);
  }
}

// This smoke test exercises what only the built Electron app and standalone plain-Node host show
// together: the production Content Security Policy, the real `host-worker` utility process,
// HTTP/2 mTLS PAKE pairing and `media:` range/preview streaming against `out/host/index.js`, and
// live offline cached browsing after the host process stops.
describe('Phase 1 host sync smoke test', () => {
  // Launches an isolated app profile so paired hosts and per-host catalogs never leak across files.
  test.override('app', freshApp);

  test(
    'pairs with a spawned Prism Host, syncs and streams media, and keeps browsing cached data offline',
    { timeout: 60_000 },
    async ({ onTestFailed, page }) => {
      const tempLibrary = await createTempHostLibrary({
        libraryName: LIBRARY_NAME,
        rootMedia: [...ROOT_PHOTOS, VIDEO],
        subfolderName: SUBFOLDER_NAME,
        subfolderPhoto: SUBFOLDER_PHOTO,
      });
      let host: SpawnedPrismHost | null = null;
      // The host's own log says why it couldn't serve something, such as a missing ffmpeg.
      onTestFailed(({ task }) => keepLog(task, 'host', host?.output() ?? ''));

      try {
        host = await startSpawnedHost({
          allowedBrowseRoots: [tempLibrary.parentDir],
          name: HOST_NAME,
        });

        await pairWithHost(page, host);
        await pickHostLibraryFolder(
          page,
          HOST_NAME,
          tempLibrary.parentLabel,
          tempLibrary.libraryName,
        );

        // Wait for the host library view to open and receive the host's synced catalog snapshot.
        await page.getByRole('listbox', { name: 'Folder contents' }).waitFor(SYNC_TIMEOUT);
        await page.getByText('Read-only').first().waitFor(SYNC_TIMEOUT);

        const tree = page.getByRole('tree', { name: 'Folders' });
        await tree.getByRole('treeitem', { name: LIBRARY_NAME }).waitFor(SYNC_TIMEOUT);
        await tree.getByRole('treeitem', { name: SUBFOLDER_NAME }).waitFor(SYNC_TIMEOUT);

        for (const entryName of [...ROOT_PHOTOS, VIDEO]) {
          await waitForThumbnailLoaded(page, entryName);
        }

        // Open the subfolder once while online so its thumbnail is also cached locally before going offline.
        await tree.getByRole('treeitem', { name: SUBFOLDER_NAME }).click();
        await waitForThumbnailLoaded(page, SUBFOLDER_PHOTO);
        await tree.getByRole('treeitem', { name: LIBRARY_NAME }).click();
        await waitForThumbnailLoaded(page, 'landscape.jpg');

        await verifyPhotoPreviewAndZoom(page);
        await verifyVideoRangeStreaming(page);

        // Stop the standalone host process and confirm offline cached browsing keeps working cleanly.
        await host.stopProcess();
        await page.getByRole('button', { name: /Host offline/u }).waitFor(SYNC_TIMEOUT);

        await tree.getByRole('treeitem', { name: SUBFOLDER_NAME }).click();
        await waitForThumbnailLoaded(page, SUBFOLDER_PHOTO);

        await tree.getByRole('treeitem', { name: LIBRARY_NAME }).click();
        await waitForThumbnailLoaded(page, 'landscape.jpg');
        await waitForThumbnailLoaded(page, VIDEO);
      } finally {
        await host?.stop();
        await tempLibrary.cleanup();
      }
    },
  );
});
