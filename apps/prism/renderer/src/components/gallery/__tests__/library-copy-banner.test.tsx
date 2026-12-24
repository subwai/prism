import { renderInLibrary } from '#components/__tests__/render';
import { GalleryFrame } from '#components/gallery/gallery-frame';
import { fakeAPI, photo, sendActivity } from '#data/__tests__/fixtures';
import { emptyFilter, IDLE_ACTIVITY } from '@prism/shared';
import { useLoaderData } from 'react-router';
import { expect, test } from 'vitest';

function GalleryUnderTest() {
  const data = useLoaderData() as Parameters<typeof GalleryFrame>[0]['data'];
  return (
    <GalleryFrame data={data} mode="grid" selected={photo}>
      <div>Photos</div>
    </GalleryFrame>
  );
}

test('a folder Prism Host keeps as a copy says that changes don’t reach the library', async () => {
  const api = fakeAPI([photo]);
  const { screen } = await renderInLibrary(<GalleryUnderTest />, {
    api,
    loader: async ({ library }) => ({
      trail: [{ id: '.', name: 'Pictures' }],
      view: await library.openGallery({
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
    width: 1180,
  });
  await expect.element(screen.getByText('Photos', { exact: true })).toBeVisible();
  const warning = screen.getByText(
    'Prism Host keeps this folder as a copy. Changes you make here don’t reach your library.',
  );
  expect(warning.query()).toBeNull();

  // Such as when the primary moves to another host while the old one's folder is open.
  sendActivity(api, { ...IDLE_ACTIVITY, isLibraryCopy: true });
  await expect.element(warning).toBeVisible();
  // It only warns: the folder still takes edits.
  await expect.element(screen.getByRole('group', { name: 'Rating' })).toBeVisible();

  sendActivity(api, IDLE_ACTIVITY);
  await expect.element(warning).not.toBeInTheDocument();
});
