import { renderInLibrary } from '#components/__tests__/render';
import { AppMenuButton } from '#components/app-menu-button';
import { expect, test, vi } from 'vitest';

test('on Windows, opens the menu below itself and leaves focus where it was', async () => {
  const { screen } = await renderInLibrary(
    <>
      <AppMenuButton />
      <input aria-label="Name" />
    </>,
    { platform: 'win32' },
  );
  const popUp = vi.spyOn(globalThis.app.menu, 'popUp');
  const name = screen.getByRole('textbox', { name: 'Name' });
  await name.click();

  const button = screen.getByRole('button', { name: 'Menu' });
  await button.click();

  const { left, bottom } = button.element().getBoundingClientRect();
  expect(popUp).toHaveBeenCalledExactlyOnceWith({ left, top: bottom });
  await expect.element(name).toHaveFocus();
});

test('on macOS, whose menu is at the top of the screen, there is no button', async () => {
  const { screen } = await renderInLibrary(
    <>
      <AppMenuButton />
      <p>Page</p>
    </>,
    { platform: 'darwin' },
  );
  await expect.element(screen.getByText('Page')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Menu' }).query()).toBeNull();
});
