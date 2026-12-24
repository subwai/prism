import { spec } from '#photos/worker/views/__tests__/library-fixtures';
import { LibraryViews } from '#photos/worker/views/library-views';
import type { Catalog } from '@prism/catalog';
import type { Indexer } from '@prism/library';
import { expect, test, vi } from 'vitest';

/** Unsubscribes from what the fake catalog never sends. */
function unsubscribe() {
  // Nothing to stop.
}

test('a view the catalog fails to open stops the read it started', async () => {
  const reads: AbortSignal[] = [];
  const settled = Promise.resolve();
  const views = new LibraryViews({
    catalog: {
      call: (method: string) =>
        method === 'openView' ? Promise.reject(new Error('The catalog is closed.')) : settled,
      onEvent: () => unsubscribe,
    } as unknown as Catalog,
    details: {
      setUrgent: vi.fn(),
      start: vi.fn(),
      wake: vi.fn(),
    },
    indexer: {
      index(_scope: unknown, signal: AbortSignal) {
        reads.push(signal);
        return { done: settled, error: null, errors: [], finished: false };
      },
    } as unknown as Indexer,
    signal: new AbortController().signal,
  });
  await expect(views.open(spec())).rejects.toThrow('The catalog is closed.');
  expect(reads.map((signal) => signal.aborted)).toEqual([true]);
});
