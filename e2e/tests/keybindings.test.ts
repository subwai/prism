import { freshApp, openPhoto, test } from '#support/fixtures';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ElectronApplication } from 'playwright-core';
import { describe, expect } from 'vitest';

/** Where the app reads `keybindings.json`, in this test's own profile. */
async function keybindingsFile(app: ElectronApplication) {
  const folder = await app.evaluate(({ app: electron }) => electron.getPath('userData'));
  return path.join(folder, 'keybindings.json');
}

function menuAccelerator(app: ElectronApplication, id: string) {
  return app.evaluate(
    ({ Menu }, item) => Menu.getApplicationMenu()?.getMenuItemById(item)?.accelerator ?? null,
    id,
  );
}

// Creating the template and read-only defaults file is covered by the main process's unit tests,
// and what the window makes of the rules it reads is covered by the renderer's component tests.
// This covers the live file watch updating both the native menu's shortcut and the window's keys.
describe('keybindings.json', () => {
  // The test writes the rules the app keeps reading, so it launches the app afresh.
  test.override('app', freshApp);

  test('rules take effect as the file is saved, in keys and in the menu', async ({ app, page }) => {
    await openPhoto(page);
    await writeFile(
      await keybindingsFile(app),
      `// Mine
      [
        { "key": "n", "command": "next", "when": "viewerFocus" },
        { "key": "alt+o", "command": "openFolder" },
      ]`,
    );
    await expect.poll(() => menuAccelerator(app, 'open-folder')).toBe('Alt+O');
    await page.keyboard.press('n');
    await page
      .getByRole('region', { name: 'Image preview' })
      .getByRole('img', { name: 'portrait.jpg' })
      .waitFor({ state: 'visible' });
  });
});
