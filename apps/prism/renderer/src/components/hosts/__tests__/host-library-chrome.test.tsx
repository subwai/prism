import { renderInLibrary } from '#components/__tests__/render';
import { FolderTree } from '#components/folder-tree/folder-tree';
import { GalleryFrame } from '#components/gallery/gallery-frame';
import { GalleryStatus } from '#components/gallery/gallery-status';
import { fakeAPI, photo, sendActivity } from '#data/__tests__/fixtures';
import { emptyFilter, IDLE_ACTIVITY, type PhotoRoot } from '@prism/shared';
import { useLoaderData } from 'react-router';
import { describe, expect, test, vi } from 'vitest';

const HOST_ROOT: Partial<PhotoRoot> = {
  location: 'network',
  name: 'Family Archive',
  readOnlyReason: 'This host shares the library for viewing.',
  source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
};

function GalleryUnderTest() {
  const data = useLoaderData() as Parameters<typeof GalleryFrame>[0]['data'];
  return (
    <GalleryFrame data={data} mode="grid" selected={photo}>
      <div>Photos</div>
    </GalleryFrame>
  );
}

describe('host library chrome, read-only UX, and host activity', () => {
  test('shows one Read-only badge and a Host badge, disables rating stars, and surfaces updateRequired banner', async () => {
    const api = fakeAPI([photo]);
    const updateMessage = 'Update Prism to write to this newer catalog.';
    const { library, screen } = await renderInLibrary(
      <div className="flex min-h-0 flex-1">
        <FolderTree
          root={{
            id: '.',
            location: 'network',
            name: 'Family Archive',
            readOnlyReason: 'This host shares the library for viewing.',
            session: 'test',
            source: { hostId: 'host-1', kind: 'host', libraryId: 'lib-1' },
            updateRequired: updateMessage,
          }}
          trail={[{ id: '.', name: 'Family Archive' }]}
          mode="grid"
          onNavigate={() => null}
        />
        <GalleryUnderTest />
      </div>,
      {
        api,
        loader: async ({ library: session }) => ({
          trail: [{ id: '.', name: 'Family Archive' }],
          view: await session.openGallery({
            descending: false,
            directoryId: '.',
            filter: emptyFilter(),
            recursive: false,
            search: '',
            show: 'all',
            sort: 'name',
            suggesting: false,
          }),
        }),
        root: { ...HOST_ROOT, updateRequired: updateMessage },
        width: 1180,
      },
    );

    await expect.element(screen.getByText(updateMessage)).toBeVisible();
    // Once for the whole library, saying why when pointed at.
    await expect.element(screen.getByText('Read-only', { exact: true })).toBeVisible();
    await expect.element(screen.getByTitle(updateMessage)).toHaveTextContent('Read-only');
    // Including subfolders doesn't change where the library is.
    await screen.getByRole('button', { name: 'Include subfolders' }).click();
    await expect
      .element(screen.getByRole('button', { name: 'Include subfolders' }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect.element(screen.getByText('Host', { exact: true })).toBeVisible();

    // Star rating controls are disabled on read-only libraries.
    const ratingGroup = screen.getByRole('group', { name: 'Rating (read-only)' });
    await expect.element(ratingGroup).toBeVisible();
    await expect.element(ratingGroup.getByRole('button', { name: '1 star' })).toBeDisabled();
    expect(api.rateEntry).not.toHaveBeenCalled();
    // Nothing can be added to a library this Mac can't edit.
    expect(screen.getByRole('button', { name: 'Add Photos…' }).query()).toBeNull();

    // Library hosts button is accessible from the sidebar chrome.
    await expect.element(screen.getByRole('button', { name: 'Library hosts' })).toBeVisible();
    expect(library.root.readOnlyReason).toBe('This host shares the library for viewing.');
  });

  test('shows host background activity and Host offline status in the activity panel', async () => {
    const api = fakeAPI([photo]);
    const { screen } = await renderInLibrary(
      <GalleryStatus
        mode="filmstrip"
        trail={[{ id: '.', name: 'Family Archive' }]}
        pending={false}
        state={{ count: 2048, loading: false, unread: 0, unsupported: 0 }}
        selected={null}
        size={160}
        onSize={() => null}
      />,
      { api, root: HOST_ROOT },
    );

    sendActivity(api, {
      ...IDLE_ACTIVITY,
      details: { photos: 1000, read: 250, unreadable: 0 },
      jobs: { ...IDLE_ACTIVITY.jobs, details: { running: 4, waiting: 12 } },
      walk: { found: 4000, fullRead: false, looked: 1200 },
    });

    const indicator = screen.getByRole('button', { name: '2,048 photos' });
    await expect.element(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    const popoverId = indicator.element().getAttribute('interestfor') ?? '';
    const popover = document.querySelector<HTMLElement>(`[id="${popoverId}"]`);
    expect(popover?.textContent).toContain('Host working in the background');
    expect(popover?.textContent).toContain('FoldersChecking · 1,200 of 4,000');
    expect(popover?.textContent).toContain('Photo details250 of 1,000');

    // When host goes offline, status and popover say Host offline (not Share offline).
    sendActivity(api, { ...IDLE_ACTIVITY, offline: true });
    await expect.element(screen.getByText('2,048 photos · Host offline')).toBeVisible();
    expect(popover?.textContent).toContain('Host offline · showing the catalog');
    expect(popover?.textContent).toContain('FoldersHost offline');

    // A mirror that stands in for it is named, as that is where photos come from now.
    sendActivity(api, { ...IDLE_ACTIVITY, offline: true, otherHost: 'Attic Mirror' });
    await vi.waitFor(() => {
      expect(popover?.textContent).toContain('Host offline · showing photos from Attic Mirror');
    });
  });
});
