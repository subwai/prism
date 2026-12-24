import { keepLog } from '#support/evidence';
import { answerFolderDialog, freshApp, test } from '#support/fixtures';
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
import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { describe, expect, onTestFinished } from 'vitest';

const require = createRequire(import.meta.url);

const HOST_NAME = 'Editing Test Host';
const LIBRARY_NAME = 'Family Photos';
const ADDED_PHOTO = 'from-the-mac.jpg';
const WRITE_TIMEOUT = { interval: 250, timeout: 30_000 };

/** Native menus can't be clicked from the page, so each one that opens picks `label` at once. */
function answerMenusWith(app: ElectronApplication, label: string) {
  return app.evaluate(({ Menu }, chosen) => {
    Menu.prototype.popup = function popup(options) {
      this.items.find((item) => item.label === chosen)?.click();
      options?.callback?.();
    };
  }, label);
}

/** Makes the host the library's primary from Library Hosts, and opens the library again. */
async function makeHostPrimary(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Library hosts' }).click();
  await page.getByRole('button', { name: 'Make Primary…' }).click();
  const confirm = page.getByRole('dialog', { name: `Make “${HOST_NAME}” the library’s primary?` });
  await confirm.getByRole('button', { exact: true, name: 'Make Primary' }).click();
  const status = page.getByRole('region', { name: 'Host status' });
  await status.getByText('Primary host').waitFor(SYNC_TIMEOUT);
  // The library opened read-only, so it opens again to take edits.
  await status.getByRole('button', { name: 'Open library' }).click();
}

/** A photo on this Mac, outside the library, to add through the host. */
async function photoOnTheMac(): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'e2e-added-photo-'));
  onTestFinished(() => rm(folder, { force: true, recursive: true }));
  const photo = path.join(folder, ADDED_PHOTO);
  await copyFile(require.resolve('@prism/test-media/small.jpg'), photo);
  return photo;
}

// Only the built app and a spawned host show this together: the real main process saving the
// host's role, the host worker's outbox sync, and the primary writing into its library on disk.
describe('editing through a primary host', () => {
  test.override('app', freshApp);

  test(
    'an owner makes the host primary, then rates, renames and adds a photo through it',
    { timeout: 120_000 },
    async ({ app, onTestFailed, page }) => {
      const library = await createTempHostLibrary({
        libraryName: LIBRARY_NAME,
        rootMedia: ['landscape.jpg', 'portrait.jpg'],
        subfolderName: 'Trips',
        subfolderPhoto: 'trip-photo.jpg',
      });
      let host: SpawnedPrismHost | null = null;
      onTestFailed(({ task }) => keepLog(task, 'host', host?.output() ?? ''));
      try {
        host = await startSpawnedHost({ allowedBrowseRoots: [library.parentDir], name: HOST_NAME });
        await pairWithHost(page, host);
        await pickHostLibraryFolder(page, HOST_NAME, library.parentLabel, library.libraryName);
        const grid = page.getByRole('listbox', { name: 'Folder contents' });
        await grid.waitFor(SYNC_TIMEOUT);
        await page.getByText('Read-only', { exact: true }).waitFor(SYNC_TIMEOUT);

        await makeHostPrimary(page);
        // The library opens again, now editable: the sidebar's badge goes, and Add Photos shows.
        await page.getByRole('button', { name: 'Add Photos…' }).waitFor(SYNC_TIMEOUT);
        await expect(page.getByText('Read-only', { exact: true }).count()).resolves.toBe(0);
        await waitForThumbnailLoaded(page, 'landscape.jpg');

        // A rating goes into the photo's own file on the host.
        await grid.getByRole('option', { name: 'landscape.jpg' }).click();
        await page
          .getByRole('group', { name: 'Rating' })
          .getByRole('button', { name: '4 stars' })
          .click();
        await expect
          .poll(
            async () =>
              (await readFile(path.join(library.libraryDir, 'landscape.jpg'))).toString('latin1'),
            WRITE_TIMEOUT,
          )
          .toMatch(/xmp:Rating(?:="|>)4/u);

        // A rename shows at once, and the host renames the file.
        await answerMenusWith(app, 'Rename…');
        await grid.getByRole('option', { name: 'portrait.jpg' }).click({ button: 'right' });
        const rename = page.getByRole('dialog', { name: 'Rename “portrait.jpg”' });
        await rename.waitFor();
        await page.keyboard.type('sunset');
        await page.keyboard.press('Enter');
        await grid.getByRole('option', { name: 'sunset.jpg' }).waitFor(SYNC_TIMEOUT);
        await expect
          .poll(() => readdir(library.libraryDir), WRITE_TIMEOUT)
          .toEqual(expect.arrayContaining(['sunset.jpg']));

        // An added photo shows at once, uploads, and the host files it in the folder shown.
        await answerFolderDialog(app, await photoOnTheMac());
        await page.getByRole('button', { name: 'Add Photos…' }).click();
        await grid.getByRole('option', { name: ADDED_PHOTO }).waitFor(SYNC_TIMEOUT);
        await expect
          .poll(() => readdir(library.libraryDir), WRITE_TIMEOUT)
          .toEqual(expect.arrayContaining([ADDED_PHOTO]));

        const files = await readdir(library.libraryDir);
        expect(files).not.toContain('portrait.jpg');
        expect(files.filter((name) => !name.startsWith('.'))).toEqual(
          expect.arrayContaining(['Trips', 'landscape.jpg', 'sunset.jpg', ADDED_PHOTO]),
        );
      } finally {
        await host?.stop();
        await library.cleanup();
      }
    },
  );
});
