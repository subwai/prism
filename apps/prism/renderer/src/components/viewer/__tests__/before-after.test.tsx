import { renderInLibrary } from '#components/__tests__/render';
import { settle, viewer, zoomOf } from '#components/viewer/__tests__/open-photo';
import { ImageViewer } from '#components/viewer/image-viewer';
import { fakeAPI } from '#data/__tests__/fixtures';
import { setViewerPreferences } from '#data/preferences/viewer-preferences';
import type { PhotoEntry } from '@prism/shared';
import landscape from '@prism/test-media/landscape.jpg?url';
import portrait from '@prism/test-media/portrait.jpg?url';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

// Nothing serves `media:` URLs here, so each test chooses the picture that previews show.
const previewed = vi.hoisted(() => ({ picture: '' }));
vi.mock(import('#data/media/previews'), async (importOriginal) => ({
  ...(await importOriginal()),
  previewURL: (_sessionId, _entry, version) =>
    `${previewed.picture}?preview=${version?.isUnedited ? 'before' : 'after'}`,
}));

const PLAIN: PhotoEntry = { id: 'plain.jpg', kind: 'image', name: 'plain.jpg', parentId: '.' };

function editedPhoto(name: string): PhotoEntry {
  return { adjustmentsHash: 'abc123', id: name, kind: 'image', name, parentId: '.' };
}

function BrowsableViewer({ entries }: { entries: PhotoEntry[] }) {
  const [index, setIndex] = useState(0);
  return (
    <ImageViewer
      autoFocus
      browsing={{ count: entries.length, index, step: (offset) => setIndex(index + offset) }}
      selected={entries[index] ?? null}
    />
  );
}

/**
 * Shows the edited photo `name` in the viewer, with a photo that has no edits after it. Previews
 * show `picture`, and originals the landscape one.
 */
async function showEditedPhoto(name: string, picture: string) {
  previewed.picture = picture;
  setViewerPreferences({ fit: true, muted: false, showInfo: false, volume: 1 });
  const entries = [editedPhoto(name), PLAIN];
  const api = fakeAPI(entries);
  // The edits are in the URL's query, which the server of test pictures ignores.
  api.getOriginalURL.mockResolvedValue(landscape);
  const { screen } = await renderInLibrary(<BrowsableViewer entries={entries} />, { api });
  const photo = viewer(screen).getByRole('img', { name });
  await expect.element(photo).toHaveAttribute('src', `${picture}?preview=after`);
  await expect.element(photo).toBeVisible();
  (viewer(screen).element() as HTMLElement).focus();
  return { photo, screen };
}

/** The horizontal middle of `element` on screen, in pixels. */
function middleOf(element: Element) {
  const { left, right } = element.getBoundingClientRect();
  return (left + right) / 2;
}

// The key itself, which `keyboard` types as any other character.
const BACKSLASH = '\\';
const UNEDITED = `${landscape}?unedited=1`;

test('backslash shows the photo before its edits and after, until the viewer moves on', async () => {
  // Of another shape than the original, as a crop makes it.
  const { photo, screen } = await showEditedPhoto('edited.jpg', portrait);
  const button = screen.getByRole('button', { name: /Lightroom edits/u });
  await expect.element(button).toHaveAttribute('aria-pressed', 'false');

  await userEvent.keyboard(BACKSLASH);
  await expect.element(photo).toHaveAttribute('src', UNEDITED);
  await expect.element(button).toHaveAttribute('aria-pressed', 'true');
  // Its other shape is centred all the same.
  const middle = middleOf(viewer(screen).element());
  await expect.poll(() => middleOf(photo.element())).toBeCloseTo(middle, 0);

  await userEvent.keyboard(BACKSLASH);
  await expect.element(photo).toHaveAttribute('src', `${portrait}?preview=after`);

  // Moving on and back shows the edits again, and a photo without edits has none to turn off.
  await userEvent.keyboard(BACKSLASH);
  await expect.element(photo).toHaveAttribute('src', UNEDITED);
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(viewer(screen).getByRole('img', { name: PLAIN.name })).toBeVisible();
  await expect.element(button).toBeDisabled();
  await userEvent.keyboard('{ArrowLeft}');
  await expect.element(photo).toHaveAttribute('src', `${portrait}?preview=after`);
  await expect.element(button).toHaveAttribute('aria-pressed', 'false');
});

test('turning the edits off keeps the photo zoomed in, and never blank', async () => {
  const { photo, screen } = await showEditedPhoto('edited.CR3', landscape);
  const { actual } = zoomOf(screen);
  await userEvent.keyboard('{Shift>}F{/Shift}');
  await expect.element(screen.getByRole('button', { name: 'Fit to window' })).toBeVisible();
  await expect.poll(() => zoomOf(screen).scale).toBeCloseTo(actual, 1);
  await expect.element(photo).toHaveAttribute('src', `${landscape}?adjustments=abc123`);
  const before = await settle(screen);

  const shown: (string | null)[] = [];
  const observer = new MutationObserver(() => shown.push(photo.element().getAttribute('src')));
  observer.observe(photo.element(), { attributeFilter: ['src'] });
  await userEvent.keyboard(BACKSLASH);
  await expect.element(photo).toHaveAttribute('src', UNEDITED);
  await settle(screen);
  observer.disconnect();
  // Zoomed in, the edited original stays until something unedited has decoded: it never drops back
  // to the edited photo's smaller preview.
  expect(shown.at(-1)).toBe(UNEDITED);
  expect(shown).not.toContain(`${landscape}?preview=after`);
  const after = zoomOf(screen);
  expect(after.scale).toBeCloseTo(before.scale, 1);
  expect(after.left).toBeCloseTo(before.left, 0);
  expect(after.top).toBeCloseTo(before.top, 0);
});
