import type { SpawnedPrismHost } from '#support/prism-host';
import type { Page } from 'playwright-core';
import { expect } from 'vitest';

/** How long a host test waits for the host to sync something to the app. */
export const SYNC_TIMEOUT = { timeout: 20_000 };

/** Pairs the desktop app with the spawned host through the start screen's manual address flow. */
export async function pairWithHost(page: Page, host: SpawnedPrismHost): Promise<void> {
  await page.getByRole('button', { name: 'Connect by address…' }).click();
  await page.getByRole('heading', { name: 'Pair with a Prism Host' }).waitFor();
  await page.getByLabel('Host address').fill(host.host);
  await page.getByLabel('Port').fill(String(host.port));
  await page.getByLabel('One-time pairing code').fill(host.setupCode);
  await page.getByRole('button', { name: 'Pair host' }).click();
}

/** Walks the owner folder picker dialog to select `libraryName` inside the allowed browse root. */
export async function pickHostLibraryFolder(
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
export async function waitForThumbnailLoaded(page: Page, entryName: string): Promise<void> {
  const image = page.getByRole('option', { name: entryName }).locator('img');
  await image.waitFor(SYNC_TIMEOUT);
  await expect
    .poll(
      () => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
      SYNC_TIMEOUT,
    )
    .toBe(true);
}
