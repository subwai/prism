import type { PinnedOriginalsAPI } from '@prism/shared';
import { vi } from 'vitest';

/**
 * Pinning the folders of a library on a host, as the worker answers it: every call succeeds,
 * and `folderId` alone is pinned after it, or nothing is.
 */
export function fakePinnedOriginals() {
  return {
    setFolderPinned: vi.fn((folderId: string, isPinned: boolean) =>
      Promise.resolve(isPinned ? [folderId] : []),
    ),
  } satisfies PinnedOriginalsAPI;
}
