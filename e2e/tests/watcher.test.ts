import { answerFolderDialog, test } from '#support/fixtures';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, onTestFinished } from 'vitest';

function photo(file: string, background: string, width = 400) {
  return sharp({ create: { background, channels: 3, height: 300, width } }).toFile(file);
}

// Only the real app exercises OS file watching through the worker, catalog and window together.
describe('folder watching', () => {
  test('reflects added, removed, and rewritten photos and a new subfolder', async ({
    app,
    page,
  }) => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'e2e-watch-'));
    onTestFinished(() => rm(folder, { force: true, recursive: true }));
    await photo(path.join(folder, 'first.jpg'), '#2a5d9f');
    await answerFolderDialog(app, folder);
    await page.getByRole('button', { name: 'Choose a folder' }).click();
    const grid = page.getByRole('listbox', { name: 'Folder contents' });
    await grid.getByRole('option', { name: 'first.jpg' }).waitFor();

    // A photo added on disk appears, and a removed one disappears.
    await photo(path.join(folder, 'second.jpg'), '#8a6d2f');
    await grid.getByRole('option', { name: 'second.jpg' }).waitFor();
    await rm(path.join(folder, 'second.jpg'));
    await grid.getByRole('option', { name: 'second.jpg' }).waitFor({ state: 'detached' });

    // A rewritten photo gets a new thumbnail and updates while open in the preview.
    const thumbnail = grid.getByRole('option', { name: 'first.jpg' }).locator('img');
    await thumbnail.waitFor();
    const beforeSrc = await thumbnail.getAttribute('src');
    await grid.getByRole('option', { name: 'first.jpg' }).click();
    await page.keyboard.press('Space');
    const shown = page.getByRole('region', { name: 'Image preview' }).getByRole('img', {
      name: 'first.jpg',
    });
    await shown.waitFor({ state: 'visible' });
    await photo(path.join(folder, 'first.jpg'), '#3f8a4f', 600);
    await expect
      .poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth), {
        timeout: 10_000,
      })
      .toBe(600);
    await page.keyboard.press('Escape');
    await expect.poll(() => thumbnail.getAttribute('src'), { timeout: 10_000 }).not.toBe(beforeSrc);

    // A new subfolder appears in the sidebar.
    await mkdir(path.join(folder, 'Trips'));
    await page.getByRole('tree', { name: 'Folders' }).getByText('Trips').waitFor();
  });
});
