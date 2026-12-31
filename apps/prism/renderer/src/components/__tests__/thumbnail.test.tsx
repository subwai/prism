import { renderInLibrary } from '#components/__tests__/render';
import { Thumbnail } from '#components/thumbnail';
import { fakeAPI, photo, sendThumbnail } from '#data/__tests__/fixtures';
import type * as Shared from '@prism/shared';
import { cachedThumbnailURL, type PhotoEntry } from '@prism/shared';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';

const servedCachedURLs = new Map<string, string>();
vi.mock('@prism/shared', async (importOriginal) => {
  const shared = await importOriginal<typeof Shared>();
  return {
    ...shared,
    cachedThumbnailURL(
      ...args: Parameters<typeof shared.cachedThumbnailURL>
    ): ReturnType<typeof shared.cachedThumbnailURL> {
      const url = shared.cachedThumbnailURL(...args);
      return servedCachedURLs.get(url) ?? url;
    },
  };
});

/** A small image the window can load, as a thumbnail the worker made. */
async function madeThumbnail() {
  const canvas = new OffscreenCanvas(40, 30);
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = 'seagreen';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return URL.createObjectURL(await canvas.convertToBlob());
}

const entry = { ...photo, metadata: { accessedMs: 0, createdMs: 0, modifiedMs: 2, size: 1 } };

/**
 * Waits for the window to say it shows `entry`, as a tile whose cached thumbnail is missing does.
 */
async function shown(api: ReturnType<typeof fakeAPI>) {
  await expect
    .poll(() =>
      api.reportScreenContents.mock.calls.some(([attention]) => attention.shown.includes(entry.id)),
    )
    .toBe(true);
}

test('a thumbnail shows the cached one on its first frame', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  const image = screen.container.querySelector('img');
  expect(image?.getAttribute('src')).toBe(cachedThumbnailURL('test', entry));
});

test('a thumbnail that is not cached shows once the worker sends it', async () => {
  const api = fakeAPI();
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  // The tests serve no `media:` URLs, so the cached one fails to load, as one not made yet does.
  await shown(api);
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => screen.container.querySelector('img')?.getAttribute('src')).toBe(url);
  await expect.element(screen.container.querySelector('img')).toBeVisible();
});

test('a thumbnail that fails to load is never shown broken', async () => {
  const api = fakeAPI();
  // Made, but gone since, as one the cache trimmed.
  const url = 'media://thumbnail/gone.webp';
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  await shown(api);
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => screen.container.querySelector('img')?.getAttribute('src')).toBe(url);
  await expect.element(screen.container.querySelector('img')).not.toBeVisible();
  // The tile keeps its icon until a picture has loaded, rather than standing empty.
  await expect.element(screen.container.querySelector('svg')).toBeVisible();
});

// As the grid's overscan rows are after a reset: their cached thumbnails fail, and the worker makes
// them ahead of the scroll, which it does not send again once they are on screen.
test('a thumbnail just off screen shows the one made ahead of the scroll', async () => {
  const api = fakeAPI();
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(
    <div style={{ paddingTop: '200vh' }}>
      <Thumbnail entry={entry} />
    </div>,
    { api },
  );
  await expect.poll(() => screen.container.querySelector('img')).toBeNull();
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => screen.container.querySelector('img')?.getAttribute('src')).toBe(url);
  expect(
    api.reportScreenContents.mock.calls.some(([attention]) => attention.shown.includes(entry.id)),
  ).toBe(false);
});

/** `entry`'s thumbnail, shown or not as the button toggles, as a tile that leaves the screen. */
function Toggled() {
  const [on, setOn] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOn(!on)}>
        Toggle
      </button>
      {on && <Thumbnail entry={entry} />}
    </>
  );
}

test('a thumbnail made this session shows on the first frame of a tile that comes back', async () => {
  const api = fakeAPI();
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(<Toggled />, { api });
  await shown(api);
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => screen.container.querySelector('img')?.getAttribute('src')).toBe(url);
  const toggle = screen.getByRole('button', { name: 'Toggle' });
  await toggle.click();
  await toggle.click();
  // Not the cached one first, which is missing and would leave the tile empty until it fails.
  const image = screen.container.querySelector('img');
  expect(image?.getAttribute('src')).toBe(url);
  await expect.element(image).toBeVisible();
});

/** `entry`'s thumbnail, whose metadata updates when clicked, as after a host file rewrite. */
function Rewritten({ updatedEntry }: { updatedEntry: PhotoEntry }) {
  const [current, setCurrent] = useState<PhotoEntry>(entry);
  return (
    <>
      <button type="button" onClick={() => setCurrent(updatedEntry)}>
        Rewrite
      </button>
      <Thumbnail entry={current} />
    </>
  );
}

test('a loaded cached thumbnail stays visible while a replacement streams after a file rewrite', async () => {
  const api = fakeAPI();
  const oldBlob = await madeThumbnail();
  const newBlob = await madeThumbnail();
  const updatedEntry: PhotoEntry = {
    ...entry,
    metadata: { accessedMs: 0, createdMs: 0, modifiedMs: 3, size: 2 },
    rating: 4,
  };
  const oldURL = cachedThumbnailURL('test', entry);
  servedCachedURLs.set(oldURL, oldBlob);

  try {
    const { screen } = await renderInLibrary(<Rewritten updatedEntry={updatedEntry} />, { api });
    await expect
      .poll(() => screen.container.querySelector('img')?.getAttribute('src'))
      .toBe(oldBlob);
    await expect.element(screen.container.querySelector('img')).toBeVisible();

    // Updating metadata changes the cached URL to an uncached `media:` URL that fails to load.
    // Once `<MadeThumbnail>` takes over (`span.contents`), it keeps showing the previously loaded
    // thumbnail instead of dropping to the image placeholder icon.
    await screen.getByRole('button', { name: 'Rewrite' }).click();
    await expect
      .poll(() => screen.container.querySelector('span.contents img')?.getAttribute('src'))
      .toBe(oldBlob);
    await expect
      .element(screen.container.querySelector<HTMLImageElement>('span.contents img'))
      .toBeVisible();
    expect(screen.container.querySelector('.lucide-image')).toBeNull();

    // Once the worker streams the replacement thumbnail, the tile swaps to it.
    sendThumbnail(api, { entryId: entry.id, status: 'ready', url: newBlob });
    await expect
      .poll(() => screen.container.querySelector('img')?.getAttribute('src'))
      .toBe(newBlob);
    await expect.element(screen.container.querySelector('img')).toBeVisible();
  } finally {
    servedCachedURLs.clear();
  }
});

test('an edited photo has a badge, and shows only thumbnails with its edits', async () => {
  const api = fakeAPI();
  const edited: PhotoEntry = { ...entry, adjustmentsHash: 'abc123' };
  const { screen } = await renderInLibrary(<Rewritten updatedEntry={edited} />, { api });
  await shown(api);
  await expect.element(screen.getByRole('img', { name: 'Edited' })).not.toBeInTheDocument();
  const withoutEdits = await madeThumbnail();
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url: withoutEdits });
  const shownURL = () => screen.container.querySelector('img')?.getAttribute('src');
  await expect.poll(shownURL).toBe(withoutEdits);

  await screen.getByRole('button', { name: 'Rewrite' }).click();
  await expect.element(screen.getByRole('img', { name: 'Edited' })).toBeVisible();
  await expect.poll(shownURL).not.toBe(withoutEdits);
  const withEdits = await madeThumbnail();
  sendThumbnail(api, {
    adjustmentsHash: 'abc123',
    entryId: entry.id,
    status: 'ready',
    url: withEdits,
  });
  await expect.poll(shownURL).toBe(withEdits);
});
