import { renderInLibrary } from '#components/__tests__/render';
import { PhotoPeek } from '#components/preview/photo-peek';
import { fakeAPI, sendActivity, sendThumbnail } from '#data/__tests__/fixtures';
import { HEIF_CODECS_MISSING_MESSAGE, IDLE_ACTIVITY, type PhotoEntry } from '@prism/shared';
import { expect, test } from 'vitest';

const photo: PhotoEntry = {
  id: 'IMG_0001.HEIC',
  kind: 'image',
  name: 'IMG_0001.HEIC',
  parentId: '.',
};

const video: PhotoEntry = { id: 'clip.mp4', kind: 'video', name: 'clip.mp4', parentId: '.' };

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

/**
 * Opens `entry`, whose original cannot be read, and sends its thumbnail once the window has it
 * on screen. Returns the screen and the thumbnail's URL.
 */
async function showUnreadableWithThumbnail(entry: PhotoEntry) {
  const api = fakeAPI();
  api.getOriginalURL.mockRejectedValue(new Error('The original is missing.'));
  const url = await madeThumbnail();
  const { screen } = await renderInLibrary(
    <PhotoPeek browsing={{ count: 1, index: 0 }} selected={entry} onClose={() => null} />,
    { api },
  );
  await expect
    .poll(() =>
      api.reportScreenContents.mock.calls.some(([contents]) => contents.shown.includes(entry.id)),
    )
    .toBe(true);
  sendThumbnail(api, { entryId: entry.id, status: 'ready', url });
  return { api, screen, url };
}

/** The scaled-up thumbnail the viewer shows in place of the original. */
function previewOf(screen: Awaited<ReturnType<typeof renderInLibrary>>['screen'], url: string) {
  return screen.baseElement.querySelector<HTMLImageElement>(`img[src="${url}"]`);
}

/** Shows `photo` on `platform`, where the system cannot read it. */
async function showUnreadable(platform: string) {
  const api = fakeAPI();
  api.getOriginalURL.mockRejectedValue(new Error(HEIF_CODECS_MISSING_MESSAGE));
  const { screen } = await renderInLibrary(
    <PhotoPeek browsing={{ count: 1, index: 0 }} selected={photo} onClose={() => null} />,
    { api, platform },
  );
  await expect.element(screen.getByText('Unable to display this photo')).toBeVisible();
  return screen;
}

test('on Windows, a HEIC photo that cannot be shown points to the codecs it needs', async () => {
  const screen = await showUnreadable('win32');
  await expect.element(screen.getByText(HEIF_CODECS_MISSING_MESSAGE)).toBeVisible();
});

test('elsewhere, a HEIC photo that cannot be shown says so as any photo does', async () => {
  const screen = await showUnreadable('darwin');
  await expect.element(screen.getByText(/unsupported format/u)).toBeVisible();
});

test('while the share is offline, a photo whose original cannot be read says the share is offline', async () => {
  const api = fakeAPI();
  api.getOriginalURL.mockRejectedValue(new Error('The share this library is on is offline.'));
  const { screen } = await renderInLibrary(
    <PhotoPeek browsing={{ count: 1, index: 0 }} selected={photo} onClose={() => null} />,
    { api },
  );
  // As the worker's bridge says it again to a listener that starts listening.
  await expect.element(screen.getByText('Unable to display this photo')).toBeVisible();
  sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
  await expect.element(screen.getByText('The share is offline')).toBeVisible();
  await expect.element(screen.getByText(/on a share Prism can’t reach/u)).toBeVisible();
  expect(screen.getByText('Unable to display this photo').query()).toBeNull();
});

test('a photo that cannot be shown keeps its thumbnail, with the reason over it', async () => {
  const { screen, url } = await showUnreadableWithThumbnail(photo);
  await expect
    .element(screen.getByRole('status').getByText(/Unable to display this photo/u))
    .toBeVisible();
  await expect.poll(() => previewOf(screen, url)).not.toBeNull();
  await expect.element(previewOf(screen, url)).toBeVisible();
  // The reason is over the photo, not in place of it.
  expect(screen.getByRole('heading', { name: 'Unable to display this photo' }).query()).toBeNull();
});

test('over a thumbnail, the reason says when the share is offline', async () => {
  const { api, screen, url } = await showUnreadableWithThumbnail(photo);
  await expect.poll(() => previewOf(screen, url)).not.toBeNull();
  sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
  const reason = screen.getByRole('status');
  await expect.element(reason.getByText('Preview', { exact: true })).toBeVisible();
  await expect.element(reason.getByText(/· Share offline/u)).toBeVisible();
  await expect
    .element(reason.getByText(/The share is offline. .*on a share Prism can’t reach/u))
    .toBeVisible();
  await expect.element(previewOf(screen, url)).toBeVisible();
});

test('a photo that cannot be shown, with no thumbnail, says why across the viewer', async () => {
  // The tests serve no `media:` URLs, so the cached thumbnail fails to load, as a missing one does.
  const screen = await showUnreadable('darwin');
  await expect
    .element(screen.getByRole('heading', { name: 'Unable to display this photo' }))
    .toBeVisible();
  expect(screen.baseElement.querySelector('img')).toBeNull();
});

test('a video that cannot be played keeps its thumbnail, with the reason over it', async () => {
  const { screen, url } = await showUnreadableWithThumbnail(video);
  await expect
    .element(screen.getByRole('status').getByText(/Unable to play this video/u))
    .toBeVisible();
  await expect.poll(() => previewOf(screen, url)).not.toBeNull();
  await expect.element(previewOf(screen, url)).toBeVisible();
});

test('a photo that failed while the share was offline shows once the share is back', async () => {
  const api = fakeAPI();
  api.getOriginalURL.mockRejectedValue(new Error('The share this library is on is offline.'));
  const { screen } = await renderInLibrary(
    <PhotoPeek browsing={{ count: 1, index: 0 }} selected={photo} onClose={() => null} />,
    { api },
  );
  // Sent once the reason listens, as the worker's bridge says it again to a new listener.
  await expect.element(screen.getByText('Unable to display this photo')).toBeVisible();
  sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
  await expect.element(screen.getByText('The share is offline')).toBeVisible();
  api.getOriginalURL.mockResolvedValue(await madeThumbnail());
  sendActivity(api, { ...IDLE_ACTIVITY, offline: false });
  await expect.element(screen.getByRole('img', { name: photo.name })).toBeVisible();
  expect(screen.getByText('Unable to display this photo').query()).toBeNull();
});
