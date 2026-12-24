import { keepLog } from '#support/evidence';
import { freshApp, test } from '#support/fixtures';
import {
  pairWithHost,
  pickHostLibraryFolder,
  SYNC_TIMEOUT,
  waitForThumbnailLoaded,
} from '#support/host-pairing';
import {
  createTempHostLibrary,
  type SpawnedPrismHost,
  startSpawnedHost,
} from '#support/prism-host';
import type { AppAPI } from '@prism/shared';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { describe, expect } from 'vitest';

const PRIMARY_NAME = 'Primary Test Host';
const MIRROR_NAME = 'Mirror Test Host';

/** The window's own calls to the main process, for the steps that have component tests already. */
interface AppWindow {
  app: Pick<AppAPI, 'hosts'>;
}

/** Makes the paired host the primary and `mirror` its mirror, and waits until that has every file. */
async function setUpMirror(page: Page, mirror: SpawnedPrismHost, location: string): Promise<void> {
  const mirrorHostId = await page.evaluate(
    async ({ address, code, folder, port }) => {
      const { hosts } = (globalThis as unknown as AppWindow).app;
      const [primary] = await hosts.savedHosts();
      const paired = await hosts.pair({ address, code, port });
      if (!primary || paired.kind !== 'paired') {
        throw new Error('The two hosts aren’t both paired.');
      }
      await hosts.makePrimary(primary.hostId);
      const { hostId } = paired.host;
      await hosts.makeMirror({
        hostId,
        isExistingCopy: false,
        location: folder,
        primaryHostId: primary.hostId,
      });
      return hostId;
    },
    { address: mirror.host, code: mirror.setupCode, folder: location, port: mirror.port },
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          (hostId) => (globalThis as unknown as AppWindow).app.hosts.mirrorStatus(hostId),
          mirrorHostId,
        ),
      SYNC_TIMEOUT,
    )
    .toMatchObject({ caughtUpAtMs: expect.any(Number), hasCompared: true, missingFiles: 0 });
}

// Only the built app and two spawned hosts show this together: main telling the host worker of the
// mirror, the worker turning to it once the primary's process is gone, and main streaming from it.
describe('viewing from a mirror', () => {
  test.override('app', freshApp);

  test(
    'a photo never opened before shows from the mirror once the primary is gone',
    { timeout: 90_000 },
    async ({ onTestFailed, page }) => {
      const library = await createTempHostLibrary({
        libraryName: 'Family Photos',
        rootMedia: ['landscape.jpg', 'portrait.jpg'],
        subfolderName: 'Trips',
        subfolderPhoto: 'trip-photo.jpg',
      });
      const temporaryFolder = await realpath(os.tmpdir());
      const mirrorDisk = await mkdtemp(path.join(temporaryFolder, 'e2e-mirror-disk-'));
      const hosts: SpawnedPrismHost[] = [];
      onTestFailed(({ task }) =>
        keepLog(task, 'hosts', hosts.map((host) => host.output()).join('\n')),
      );
      try {
        const primary = await startSpawnedHost({
          allowedBrowseRoots: [library.parentDir],
          name: PRIMARY_NAME,
        });
        hosts.push(primary);
        const mirror = await startSpawnedHost({
          allowedBrowseRoots: [mirrorDisk],
          name: MIRROR_NAME,
        });
        hosts.push(mirror);
        await pairWithHost(page, primary);
        await pickHostLibraryFolder(page, PRIMARY_NAME, library.parentLabel, library.libraryName);
        await waitForThumbnailLoaded(page, 'landscape.jpg');
        await setUpMirror(page, mirror, mirrorDisk);

        // The library opens again, now with a mirror to turn to.
        await page.reload();
        await waitForThumbnailLoaded(page, 'landscape.jpg');
        await primary.stopProcess();
        await page.getByText(`Host offline · showing photos from ${MIRROR_NAME}`).waitFor({
          state: 'attached',
          timeout: SYNC_TIMEOUT.timeout,
        });

        await page.getByRole('option', { name: 'landscape.jpg' }).click();
        await page.keyboard.press('Space');
        const image = page
          .getByRole('region', { name: 'Image preview' })
          .getByRole('img', { name: 'landscape.jpg' });
        await expect
          .poll(
            () => image.evaluate((shown: HTMLImageElement) => shown.complete && shown.naturalWidth),
            SYNC_TIMEOUT,
          )
          .toBe(2560);
      } finally {
        await Promise.all(hosts.map((host) => host.stop()));
        await library.cleanup();
        await rm(mirrorDisk, { force: true, maxRetries: 5, recursive: true });
      }
    },
  );
});
