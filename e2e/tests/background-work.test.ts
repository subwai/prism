import { openFolder, test } from '#support/fixtures';
import { clickMenuItem } from '#support/menus';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { describe, expect } from 'vitest';

function menuLabel(app: ElectronApplication, id: string) {
  return app.evaluate(
    ({ Menu }, item) => Menu.getApplicationMenu()?.getMenuItemById(item)?.label ?? null,
    id,
  );
}

/**
 * Points at `indicator` until the popover it opens shows `inside`. The popover opens once the
 * pointer has rested on the indicator for half a second. On CI, the apps of tests running
 * alongside share one virtual display, and a window of theirs that opens over this one makes
 * the browser see the pointer leave, so the popover stays closed. As a user would, the pointer
 * then moves off and back.
 */
async function pointUntilShown(page: Page, indicator: Locator, inside: Locator) {
  await expect
    .poll(
      async () => {
        await page.mouse.move(0, 0);
        await indicator.hover();
        return inside.waitFor({ timeout: 2000 }).then(
          () => true,
          () => false,
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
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

    const resume = page.getByRole('button', { exact: true, name: 'Resume' });
    await pointUntilShown(page, paused, resume);
    await resume.click();
    await paused.waitFor({ state: 'detached' });
    await expect.poll(() => menuLabel(app, 'pause-background-work')).toBe('Pause Background Work');
  });
});
