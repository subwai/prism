import { renderInLibrary } from '#components/__tests__/render';
import { ImageViewer } from '#components/viewer/image-viewer';
import { fakeAPI } from '#data/__tests__/fixtures';
import { setViewerPreferences } from '#data/preferences/viewer-preferences';
import type { PhotoEntry, PhotoRoot } from '@prism/shared';
import clip from '@prism/test-media/clip.webm?url';
import landscape from '@prism/test-media/landscape.jpg?url';
import small from '@prism/test-media/small.jpg?url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

const requestedPreviews: string[] = [];

vi.mock(import('#data/hosts/host-media-urls'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    hostPreviewURL(sessionId: string, entryId: string, revision = 0) {
      const protocolUrl = original.hostPreviewURL(sessionId, entryId, revision);
      requestedPreviews.push(protocolUrl);
      // Serve a real decodable image URL in browser tests while recording the real media://preview/ URL.
      return small;
    },
  };
});

const HOST_ROOT: Partial<PhotoRoot> = {
  location: 'network',
  name: 'Home NAS',
  readOnlyReason: 'This host shares the library for viewing.',
  session: 'host-sess-1',
  source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
};

const PHOTO: PhotoEntry = {
  id: 'Trips/landscape.jpg',
  kind: 'image',
  name: 'landscape.jpg',
  parentId: 'Trips',
};

const VIDEO: PhotoEntry = {
  id: 'Trips/clip.webm',
  kind: 'video',
  name: 'clip.webm',
  parentId: 'Trips',
};

afterEach(() => {
  requestedPreviews.length = 0;
  setViewerPreferences({ fit: true, muted: false, showInfo: false, volume: 1 });
});

describe('host viewer preview-to-original zoom upgrade', () => {
  test('loads screen-sized preview at fit-to-screen and upgrades to full original on zoom', async () => {
    const api = fakeAPI([PHOTO]);
    api.getOriginalURL.mockResolvedValue(landscape);

    const { screen } = await renderInLibrary(
      <ImageViewer browsing={{ count: 1, index: 0 }} selected={PHOTO} autoFocus />,
      { api, root: HOST_ROOT },
    );

    const image = screen.getByRole('img', { name: PHOTO.name });
    await expect.element(image).toBeVisible();
    await expect.element(image).toHaveAttribute('src', small);
    expect(requestedPreviews).toEqual([
      'media://preview/host-sess-1/Trips%2Flandscape.jpg?maxDimensionPx=2560',
    ]);
    // Original was not fetched while viewing at fit-to-screen.
    expect(api.getOriginalURL).not.toHaveBeenCalled();

    // Zooming in (Shift-F / actual size) seamlessly upgrades to the full original.
    await userEvent.keyboard('{Shift>}F{/Shift}');
    await expect.poll(() => api.getOriginalURL.mock.calls.length).toBe(1);
    await expect.element(image).toHaveAttribute('src', landscape);
  });

  test('direct folder libraries keep loading originals directly without requesting previews', async () => {
    const api = fakeAPI([PHOTO]);
    api.getOriginalURL.mockResolvedValue(landscape);

    const { screen } = await renderInLibrary(
      <ImageViewer browsing={{ count: 1, index: 0 }} selected={PHOTO} autoFocus />,
      { api },
    );

    const image = screen.getByRole('img', { name: PHOTO.name });
    await expect.element(image).toBeVisible();
    await expect.element(image).toHaveAttribute('src', landscape);
    expect(api.getOriginalURL).toHaveBeenCalledWith(PHOTO.id);
    expect(requestedPreviews).toEqual([]);
  });

  test('host videos keep streaming media://original/ directly rather than previews', async () => {
    const api = fakeAPI([VIDEO]);
    api.getOriginalURL.mockResolvedValue(clip);

    const { screen } = await renderInLibrary(
      <ImageViewer browsing={{ count: 1, index: 0 }} selected={VIDEO} autoFocus />,
      { api, root: HOST_ROOT },
    );

    await expect.poll(() => api.getOriginalURL.mock.calls.length).toBe(1);
    expect(api.getOriginalURL).toHaveBeenCalledWith(VIDEO.id);
    expect(requestedPreviews).toEqual([]);
    await expect
      .poll(() => screen.container.querySelector('video')?.getAttribute('src'))
      .toBe(clip);
  });
});
