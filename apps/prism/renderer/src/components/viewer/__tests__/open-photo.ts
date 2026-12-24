import { renderApp, renderInLibrary } from '#components/__tests__/render';
import { ImageViewer } from '#components/viewer/image-viewer';
import { fakeAPI } from '#data/__tests__/fixtures';
import { setViewerPreferences } from '#data/preferences/viewer-preferences';
import type { PhotoEntry } from '@prism/shared';
import landscape from '@prism/test-media/landscape.jpg?url';
import portrait from '@prism/test-media/portrait.jpg?url';
import small from '@prism/test-media/small.jpg?url';
import { createElement, useState } from 'react';
import { expect } from 'vitest';
import { userEvent } from 'vitest/browser';

export type Screen = Awaited<ReturnType<typeof renderInLibrary>>['screen'];

export function viewer(screen: Screen) {
  return screen.getByRole('region', { name: 'Image preview' });
}

/** The photo's zoom, read from its rendered box so it does not depend on the zoom library. */
export function zoomOf(screen: Screen) {
  const image = viewer(screen).element().querySelector<HTMLImageElement>('img:not([alt=""])');
  if (!image) {
    throw new Error('The viewer shows no photo');
  }
  // Unscaled and rounded to whole pixels, so compare scales with `toBeCloseTo`.
  const width = image.offsetWidth;
  const box = image.getBoundingClientRect();
  return {
    actual: image.naturalWidth / width,
    left: box.left,
    scale: box.width / width,
    top: box.top,
  };
}

type Zoom = ReturnType<typeof zoomOf>;

/** Waits for zoom and pan animations to finish, then returns where the photo rests. */
export async function settle(screen: Screen) {
  let previous: Zoom | undefined;
  await expect
    .poll(
      () => {
        const zoom = zoomOf(screen);
        const still = JSON.stringify(zoom) === JSON.stringify(previous);
        previous = zoom;
        return still;
      },
      { interval: 25 },
    )
    .toBe(true);
  return previous as Zoom;
}

const VIEWER_PHOTOS: { entry: PhotoEntry; url: string }[] = [
  {
    entry: { id: 'landscape.jpg', kind: 'image', name: 'landscape.jpg', parentId: '.' },
    url: landscape,
  },
  {
    entry: { id: 'portrait.jpg', kind: 'image', name: 'portrait.jpg', parentId: '.' },
    url: portrait,
  },
  { entry: { id: 'small.jpg', kind: 'image', name: 'small.jpg', parentId: '.' }, url: small },
];

function BrowsablePhotoViewer({ initial }: { initial: number }) {
  const [index, setIndex] = useState(initial);
  const selected = VIEWER_PHOTOS[index]?.entry ?? null;
  return createElement(ImageViewer, {
    autoFocus: true,
    browsing: {
      count: VIEWER_PHOTOS.length,
      index,
      step(offset, wrap = false) {
        const count = VIEWER_PHOTOS.length;
        const next = wrap ? (((index + offset) % count) + count) % count : index + offset;
        if (next >= 0 && next < count) {
          setIndex(next);
        }
      },
    },
    selected,
  });
}

/**
 * Renders `ImageViewer` directly inside `renderInLibrary` on `name`, without booting the full
 * app router, sidebar, or grid. Use for zoom/pan tests that only exercise the viewer itself.
 */
export async function renderPhotoViewer(name: string) {
  setViewerPreferences({ fit: true, muted: false, showInfo: false, volume: 1 });
  const api = fakeAPI(VIEWER_PHOTOS.map(({ entry }) => entry));
  const urls = new Map(VIEWER_PHOTOS.map(({ entry, url }) => [entry.id, url]));
  api.getOriginalURL.mockImplementation((id) => Promise.resolve(urls.get(id) ?? landscape));
  const initial = Math.max(
    0,
    VIEWER_PHOTOS.findIndex(({ entry }) => entry.name === name),
  );
  const rendered = await renderInLibrary(createElement(BrowsablePhotoViewer, { initial }), {
    api,
  });
  await expect.element(viewer(rendered.screen).getByRole('img', { name })).toBeVisible();
  (viewer(rendered.screen).element() as HTMLElement).focus();
  return { api, ...rendered };
}

export async function openPhoto(name: string) {
  const app = await renderApp();
  await app.screen.getByRole('option', { name }).click();
  await userEvent.keyboard('[Space]');
  await expect.element(viewer(app.screen).getByRole('img', { name })).toBeVisible();
  return app;
}
