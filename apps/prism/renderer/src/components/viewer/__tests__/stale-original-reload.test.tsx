import { renderInLibrary } from '#components/__tests__/render';
import { PhotoPeek } from '#components/preview/photo-peek';
import { fakeAPI, sendStaleEntries } from '#data/__tests__/fixtures';
import type { PhotoEntry } from '@prism/shared';
import portrait from '@prism/test-media/portrait.jpg?url';
import small from '@prism/test-media/small.jpg?url';
import { describe, expect, test } from 'vitest';

const photo: PhotoEntry = {
  id: 'first.jpg',
  kind: 'image',
  name: 'first.jpg',
  parentId: '.',
};

describe('stale original reload', () => {
  test('reloads the open photo in the viewer when its entry is marked stale', async () => {
    const api = fakeAPI([photo]);
    // HTTP asset URLs accept the `?v=1` cache-busting query string MediaCache appends on stale.
    api.getOriginalURL.mockResolvedValue(small);

    const { screen } = await renderInLibrary(
      <PhotoPeek browsing={{ count: 1, index: 0 }} selected={photo} onClose={() => null} />,
      { api },
    );
    const shown = screen
      .getByRole('region', { name: 'Image preview' })
      .getByRole('img', { name: 'first.jpg' });
    await expect.element(shown).toBeVisible();
    expect((shown.element() as HTMLImageElement).naturalWidth).toBe(600);

    api.getOriginalURL.mockResolvedValue(portrait);
    sendStaleEntries(api, [photo.id]);

    await expect.poll(() => (shown.element() as HTMLImageElement).naturalWidth).toBe(2400);
    expect(shown.element().getAttribute('src')).toContain('?v=1');
  });
});
