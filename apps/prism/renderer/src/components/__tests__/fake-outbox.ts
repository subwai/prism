import type { AddFilesResult, OutboxAPI, SetAsideEdit } from '@prism/shared';
import { vi } from 'vitest';

/**
 * The outbox of a library on a host, as the main process and the worker answer it: `setAside`
 * lists what the host set aside, dismissing takes edits off it, and adding photos answers `added`.
 */
export function fakeOutbox({
  setAside = [] as SetAsideEdit[],
  added = null as AddFilesResult | null,
} = {}) {
  let edits = [...setAside];
  return {
    addPhotos: vi.fn((_folderId: string) => Promise.resolve(added)),
    dismissSetAsideEdits: vi.fn((opIds: string[]) => {
      edits = edits.filter((edit) => !opIds.includes(edit.opId));
      return Promise.resolve();
    }),
    setAsideEdits: vi.fn(() => Promise.resolve(edits)),
  } satisfies OutboxAPI;
}
