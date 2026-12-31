import { handleMediaRequest } from '#photos/main/media-protocol/media-protocol';
import type { FolderSession } from '#photos/main/sessions';
import { expect, test, vi } from 'vitest';

test('a folder’s worker is asked for a photo with its edits, or without them for before and after', async () => {
  const call = vi.fn(() =>
    Promise.resolve({ data: Buffer.from('converted'), kind: 'bytes', type: 'image/jpeg' }),
  );
  const session = { client: { call }, id: 's1', kind: 'folder', root: '/Photos' };
  for (const url of [
    'media://original/s1/IMG_1.CR3?adjustments=abc123',
    'media://original/s1/IMG_1.CR3?unedited=1',
    'media://preview/s1/IMG_1.CR3?unedited=1&maxDimensionPx=2560',
  ]) {
    const response = await handleMediaRequest(new Request(url), {
      findSession: () => session as unknown as FolderSession,
      isEntryHidden: () => false,
      origin: () => 'app://app',
    });
    expect(await response.text()).toBe('converted');
  }
  expect(call.mock.calls).toEqual([
    ['originalToShow', 'IMG_1.CR3', 'full', false],
    ['originalToShow', 'IMG_1.CR3', 'full', true],
    ['originalToShow', 'IMG_1.CR3', 'preview', true],
  ]);
});
