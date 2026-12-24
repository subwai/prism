import { answerFolderDialog, freshApp, relaunch, test } from '#support/fixtures';
import { clickMenuItem } from '#support/menus';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished } from 'vitest';

const STEP_MS = 10_000;

// Only the real Electron app shows the full cross-process boundary: durable main-process files,
// worker filtering before port handoff on relaunch, menu commands, and auto-locking on restart.
describe('hidden folders', () => {
  test.override('app', freshApp);

  test('hides a folder across views, starts locked on relaunch, and unlocks with a preset code', async ({
    app,
    page,
    photos,
  }) => {
    page.setDefaultTimeout(STEP_MS);
    const folder = await mkdtemp(path.join(os.tmpdir(), 'e2e-hidden-'));
    onTestFinished(() => rm(folder, { force: true, recursive: true }));
    await mkdir(path.join(folder, 'Private'), { recursive: true });
    await mkdir(path.join(folder, 'Public'), { recursive: true });
    await copyFile(path.join(photos, 'landscape.jpg'), path.join(folder, 'Private', 'secret.jpg'));
    await copyFile(path.join(photos, 'portrait.jpg'), path.join(folder, 'Public', 'public.jpg'));

    await answerFolderDialog(app, folder);
    await page.getByRole('button', { name: 'Choose a folder' }).click();
    const contents = page.getByRole('listbox', { name: 'Folder contents' });
    await contents.getByRole('option', { name: 'Private' }).waitFor();
    await contents.getByRole('option', { name: 'Public' }).waitFor();

    // Configure preset code first (no folders hidden yet, so no OS authentication sheet opens).
    await clickMenuItem(app, 'hidden-folders-settings');
    await page.getByRole('heading', { name: 'Hidden Folders Settings' }).waitFor();
    const presetToggle = page.getByRole('button', { name: 'Preset code' });
    if ((await presetToggle.count()) > 0) {
      await presetToggle.click();
    }
    await page.getByLabel('Preset code', { exact: true }).fill('4321');
    await page.getByLabel('Confirm preset code').fill('4321');
    await page.getByRole('button', { name: 'Save' }).click();
    await page
      .getByRole('heading', { name: 'Hidden Folders Settings' })
      .waitFor({ state: 'hidden' });

    // Hide Private via the File menu item while selected in the grid.
    await contents.getByRole('option', { name: 'Private' }).click();
    await clickMenuItem(app, 'toggle-folder-hidden');
    await contents.getByRole('option', { name: 'Private' }).waitFor({ state: 'hidden' });
    await page.getByRole('treeitem', { name: 'Private' }).waitFor({ state: 'hidden' });
    expect(await page.getByRole('treeitem', { name: 'Private' }).count()).toBe(0);

    // Deep view excludes secret.jpg while locked.
    await page.getByRole('button', { name: 'Include subfolders' }).click();
    await contents.getByRole('option', { name: 'public.jpg' }).waitFor();
    expect(await contents.getByRole('option', { name: 'secret.jpg' }).count()).toBe(0);

    // Unlock via the View menu with the preset code.
    await clickMenuItem(app, 'toggle-hidden-folders');
    await page.getByLabel('Preset code').fill('4321');
    await page.getByRole('button', { exact: true, name: 'Unlock' }).click();
    await page.getByText('Hidden folders are visible').waitFor();
    await contents.getByRole('option', { name: 'secret.jpg' }).waitFor();

    // Navigate directly into Private before quitting.
    await page.getByRole('button', { name: 'This folder only' }).click();
    await contents.getByRole('option', { name: 'Private' }).dblclick();
    await contents.getByRole('option', { name: 'secret.jpg' }).waitFor();

    // Relaunching must always start locked at the root with Private invisible.
    const again = await relaunch(app, folder, onTestFinished);
    again.page.setDefaultTimeout(STEP_MS);
    const relaunchedContents = again.page.getByRole('listbox', { name: 'Folder contents' });
    await relaunchedContents.getByRole('option', { name: 'Public' }).waitFor();
    expect(await relaunchedContents.getByRole('option', { name: 'Private' }).count()).toBe(0);
    expect(new URL(again.page.url()).searchParams.get('folder')).toBeNull();

    // Unlocking after relaunch reveals Private again.
    await clickMenuItem(again.app, 'toggle-hidden-folders');
    await again.page.getByLabel('Preset code').fill('4321');
    await again.page.getByRole('button', { exact: true, name: 'Unlock' }).click();
    await relaunchedContents.getByRole('option', { name: 'Private' }).waitFor();
  });
});
