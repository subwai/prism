import { handleMediaRequest } from '#photos/main/media-protocol/media-protocol';
import type { FolderSession } from '#photos/main/sessions';
import { describe, expect, test, vi } from 'vitest';

describe('media protocol hidden folder gating', () => {
  const fakeSession = {
    client: {
      call: vi.fn(() => Promise.resolve('/Photos/Private/secret.jpg')),
    },
    id: 'session-1',
    kind: 'folder',
    root: '/Photos',
  } as unknown as FolderSession;

  test('returns 404 for hidden originals, previews, and entry thumbnails while locked', async () => {
    const isEntryHidden = vi.fn((_session, entryId: string) => entryId.startsWith('Private/'));

    for (const url of [
      'media://original/session-1/Private%2Fsecret.jpg',
      'media://preview/session-1/Private%2Fsecret.jpg',
      'media://thumbnail/session-1/Private%2Fsecret.jpg',
    ]) {
      const response = await handleMediaRequest(new Request(url), {
        findSession: () => fakeSession,
        isEntryHidden,
        origin: () => 'app://app',
      });
      expect(response.status).toBe(404);
    }
    expect(fakeSession.client.call).not.toHaveBeenCalled();
  });
});
