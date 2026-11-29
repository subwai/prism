import { openFolder, test } from '#support/fixtures';
import { clickMenuItem } from '#support/menus';
import type { ElectronApplication } from 'playwright-core';
import { describe, expect } from 'vitest';

function menuLabel(app: ElectronApplication, id: string) {
  return app.evaluate(
    ({ Menu }, item) => Menu.getApplicationMenu()?.getMenuItemById(item)?.label ?? null,
    id,
  );
}

// The panel and its button are covered by the renderer's component tests. Only the real app
// shows the native menu, and the pause going from main to the library's worker and back to the
// status bar in its activity.
describe('pausing background work', () => {
  test('the File menu and the status panel pause and resume it, and stay in step', async ({
    app,
    page,
  }) => {
    await openFolder(page);
    await expect(clickMenuItem(app, 'pause-background-work')).resolves.toBe(
      process.platform === 'darwin' ? 'Cmd+Shift+P' : 'Ctrl+Shift+P',
    );
    const paused = page.getByRole('button', { name: /^Paused:/u });
    await paused.waitFor();
    await expect.poll(() => menuLabel(app, 'pause-background-work')).toBe('Resume Background Work');

    await paused.click();
    await page.getByRole('button', { exact: true, name: 'Resume' }).click();
    await paused.waitFor({ state: 'detached' });
    await expect.poll(() => menuLabel(app, 'pause-background-work')).toBe('Pause Background Work');
  });
});
