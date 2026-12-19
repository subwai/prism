import { renderInLibrary } from '#components/__tests__/render';
import { Thumbnail } from '#components/thumbnail';
import { child, fakeAPI, photo, sendThumbnail } from '#data/__tests__/fixtures';
import { cachedThumbnailURL } from '@prism/shared';
import { useState } from 'react';
import { expect, test } from 'vitest';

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

test('a thumbnail that arrives after its tile has shown fades in', async () => {
  const api = fakeAPI();
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  await shown(api);
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => screen.container.querySelector('img')?.complete).toBe(true);
  const image = screen.container.querySelector('img');
  await expect.poll(() => image && getComputedStyle(image).animationName).toBe('fade-in');
});

test("a card's caption darkens its foot only once it has a picture", async () => {
  const api = fakeAPI();
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} named />, { api });
  await shown(api);
  // The scrim, the dark band that keeps the name readable, sits just before the label.
  const scrim = () => screen.getByText(entry.name).element().parentElement?.previousElementSibling;
  expect(getComputedStyle(scrim() as Element).opacity).toBe('0');
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  await expect.poll(() => getComputedStyle(scrim() as Element).opacity).toBe('1');
});

test('a photo shows an icon for its kind while its thumbnail is made', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  await shown(api);
  await expect.poll(() => screen.container.querySelector('svg.lucide-image')).not.toBeNull();
});

test('a video shows an icon for its kind while its thumbnail is made', async () => {
  const api = fakeAPI();
  const video = { ...entry, kind: 'video' as const };
  const { screen } = await renderInLibrary(<Thumbnail entry={video} />, { api });
  await shown(api);
  // The caption marks videos with the same icon, so the tile holds two.
  await expect.poll(() => screen.container.querySelectorAll('svg.lucide-video').length).toBe(2);
});

test("a folder shows a folder icon while its cover's thumbnail is made", async () => {
  const api = fakeAPI();
  const folder = {
    ...child,
    summary: {
      covers: [{ id: entry.id, kind: 'image' as const, metadata: entry.metadata }],
      hasEntries: true,
      hasSubfolders: false,
      read: true,
    },
  };
  const { screen } = await renderInLibrary(<Thumbnail entry={folder} />, { api });
  await shown(api);
  // The caption marks folders with the same icon, so the tile holds two.
  await expect.poll(() => screen.container.querySelectorAll('svg.lucide-folder').length).toBe(2);
});

test('a thumbnail that could not be made shows as missing', async () => {
  const api = fakeAPI();
  const { screen } = await renderInLibrary(<Thumbnail entry={entry} />, { api });
  await shown(api);
  sendThumbnail(api, { entryId: entry.id, message: 'Unreadable.', status: 'failed' });
  await expect.poll(() => screen.container.querySelector('svg.lucide-image-off')).not.toBeNull();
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

test('a thumbnail made this session shows on the first frame of a tile that comes back, without fading', async () => {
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
  // The browser still holds it, so it shows without fading in again.
  expect(image && getComputedStyle(image).animationName).toBe('none');
});
