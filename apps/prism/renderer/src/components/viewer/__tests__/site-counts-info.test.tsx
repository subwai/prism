import { renderInLibrary } from '#components/__tests__/render';
import { InfoPanel } from '#components/viewer/info-panel';
import { fakeAPI } from '#data/__tests__/fixtures';
import type { PhotoEntry } from '@prism/shared';
import { expect, test } from 'vitest';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A photo with `exif`, whose file the panel reads as holding nothing more. */
async function renderInfo(exif: PhotoEntry['exif']) {
  const api = fakeAPI();
  api.readFileInfo.mockResolvedValue({ groups: [], kind: 'read' });
  const entry: PhotoEntry = {
    exif,
    id: 'clip.mp4',
    kind: 'video',
    name: 'clip.mp4',
    parentId: '.',
  };
  return await renderInLibrary(<InfoPanel entry={entry} />, { api });
}

test('the panel shows what the site counted of the file, and how long ago', async () => {
  const { screen } = await renderInfo({
    siteCounts: {
      approvalPercent: 87.5,
      // A little over three days, as the panel's clock moves on a minute at a time.
      countedMs: Date.now() - 3 * DAY_MS - HOUR_MS,
      likeCount: 2000,
      viewCount: 51_000,
    },
  });
  await expect.element(screen.getByRole('heading', { name: 'From the site' })).toBeVisible();
  for (const text of ['2,000', '51,000', '87.5%', '3.9 per 100 views', '3 days ago']) {
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
  }
});

test('a file the site counted nothing of has no such section', async () => {
  const { screen } = await renderInfo({ camera: 'Canon EOS R5' });
  await expect.element(screen.getByText('Canon EOS R5')).toBeVisible();
  await expect
    .element(screen.getByRole('heading', { name: 'From the site' }))
    .not.toBeInTheDocument();
});
