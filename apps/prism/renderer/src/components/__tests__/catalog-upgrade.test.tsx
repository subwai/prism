import { renderApp } from '#components/__tests__/render';
import { UPGRADING_LABEL } from '#data/notices/catalog-upgrade';
import { LoadingScreen } from '@prism/design-system';
import type { PhotoRoot } from '@prism/shared';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import '#style.css';

test('a folder whose catalog is upgraded as it opens says so until it opens', async () => {
  const { api, screen } = await renderApp({ open: false });
  const { promise: opened, resolve: open } = Promise.withResolvers<PhotoRoot>();
  api.openFolder.mockReturnValue(opened);
  await screen.getByRole('button', { name: 'Choose a folder' }).click();
  // As the main process tells once the library worker starts upgrading, and once it is done.
  const [tellUpgrading] = api.onUpgrading.mock.lastCall ?? [];
  tellUpgrading?.(true);
  const notice = screen.getByRole('status').filter({ hasText: 'Updating the catalog…' });
  await expect.element(notice).toBeVisible();
  tellUpgrading?.(false);
  open({ id: '.', location: 'local', name: 'Pictures', session: 'test' });
  await expect.element(screen.getByRole('option', { name: 'clip.webm' })).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
});

test('the upgrade screen stays inside the window as its label shimmers', async () => {
  // The smallest the main process lets the window get.
  await page.viewport(740, 520);
  await render(<LoadingScreen label={UPGRADING_LABEL} />);
  await document.fonts.ready;
  // The shimmer's highlight slides across the label and well past it. Stepped through its
  // sweep here, rather than waited out, by moving its animation along by hand.
  const [sweep] = document.getAnimations();
  if (!sweep) {
    throw new Error('The label does not shimmer');
  }
  sweep.pause();
  const duration = Number(sweep.effect?.getComputedTiming().duration);
  const pageWidths = Array.from({ length: 21 }, (_step, step) => {
    sweep.currentTime = (duration * step) / 20;
    return document.documentElement.scrollWidth;
  });
  expect(new Set(pageWidths)).toEqual(new Set([document.documentElement.clientWidth]));
});
