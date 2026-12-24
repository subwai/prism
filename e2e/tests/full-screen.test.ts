import { openPhoto, test } from '#support/fixtures';
import { fullScreenElement } from '#support/full-screen';
import { clickMenuItem } from '#support/menus';
import { describe, expect, inject } from 'vitest';

/** Long enough for the window's own transition in and out of full screen. */
const TRANSITION = { timeout: 5000 };

// Going full screen shows even a hidden window, and takes over the screen, so only a headed run
// covers it. Double-clicking, Escape, idle pointer hiding and reader full screen are covered by
// the renderer's component tests; this covers the native View menu item and window transition.
describe.skipIf(!inject('headed'))('full screen', () => {
  test('Full Screen in the View menu fills the screen with the photo, and choosing it again comes back', async ({
    app,
    page,
  }) => {
    await openPhoto(page);
    await expect(clickMenuItem(app, 'full-screen')).resolves.toBe(
      process.platform === 'darwin' ? 'Cmd+Shift+F' : 'Ctrl+Shift+F',
    );
    await expect.poll(() => fullScreenElement(page), TRANSITION).toBe('Image preview');
    // As leaving full screen on macOS can, drop focus to the page.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await clickMenuItem(app, 'full-screen');
    await expect.poll(() => fullScreenElement(page), TRANSITION).toBe(null);
    // The viewer comes back as the window finishes leaving full screen, and takes focus back
    // with it; a key pressed before that goes to the page and is lost.
    await expect
      .poll(() => page.evaluate(() => document.activeElement !== document.body), TRANSITION)
      .toBe(true);
    await page.keyboard.press('ArrowRight');
    await page
      .getByRole('region', { name: 'Image preview' })
      .getByRole('img', { name: 'portrait.jpg' })
      .waitFor({ state: 'visible' });
  });
});
