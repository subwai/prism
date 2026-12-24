import { SUGGESTING } from '#data/filters';
import { createViewParamBatcher } from '#hooks/use-view-params';
import { expect, test } from 'vitest';

const SEARCH = 'q';

interface Committed {
  params: URLSearchParams;
  replace: boolean;
  state: unknown;
}

/** A minimal stand-in for React Router's `setSearchParams`, keeping a held rendered URL. */
function fakeRouter(initial = '') {
  let rendered = new URLSearchParams(initial);
  const commits: Committed[] = [];
  return {
    commit(
      updater: (current: URLSearchParams) => URLSearchParams,
      options: { preventScrollReset: boolean; replace: boolean; state: unknown },
    ) {
      const params = updater(rendered);
      commits.push({ params, replace: options.replace, state: options.state });
    },
    commits,
    get rendered() {
      return rendered;
    },
    setRendered(search: string) {
      rendered = new URLSearchParams(search);
    },
  };
}

test('a preview opened together with another change still pushes one history entry with its state', async () => {
  const batcher = createViewParamBatcher();
  const router = fakeRouter();
  const state = { previewOpened: true };

  batcher.update({
    changes: { cover: null, preview: 'beach.jpg', slideshow: null },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
    push: true,
    state,
  });
  batcher.update({
    changes: { [SEARCH]: 'beach' },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
  });

  await Promise.resolve();
  expect(router.commits).toHaveLength(1);
  expect(router.commits[0]?.params.toString()).toBe('preview=beach.jpg&q=beach');
  expect(router.commits[0]?.replace).toBe(false);
  expect(router.commits[0]?.state).toEqual(state);
});

test('a change made before the last one reaches the URL keeps that one too', async () => {
  const batcher = createViewParamBatcher();
  const router = fakeRouter();

  batcher.update({
    changes: { [SUGGESTING]: '1' },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
  });
  await Promise.resolve();

  // The first navigation has not rendered yet, so `router.rendered` is still empty.
  batcher.update({
    changes: { [SEARCH]: 'beach' },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
  });
  await Promise.resolve();

  expect(router.commits.at(-1)?.params.toString()).toBe('suggest=1&q=beach');
});

test('the search field left and taken again at once stays in use', async () => {
  const batcher = createViewParamBatcher();
  const router = fakeRouter('suggest=1');
  const suggestFilters = (suggesting: boolean) => {
    if (batcher.searchAsAsked('entry-1', router.rendered).has(SUGGESTING) !== suggesting) {
      batcher.update({
        changes: { [SUGGESTING]: suggesting ? '1' : null },
        commit: router.commit,
        fromKey: 'entry-1',
        initialState: null,
      });
    }
  };

  // Leave and return in the same task.
  suggestFilters(false);
  suggestFilters(true);
  await Promise.resolve();

  batcher.update({
    changes: { [SEARCH]: 'beach' },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
  });
  await Promise.resolve();

  expect(router.commits.at(-1)?.params.toString()).toBe('suggest=1&q=beach');
});

test('forgets what was asked once navigation moves to another history entry', async () => {
  const batcher = createViewParamBatcher();
  const router = fakeRouter();

  batcher.update({
    changes: { [SEARCH]: 'old' },
    commit: router.commit,
    fromKey: 'entry-1',
    initialState: null,
  });
  await Promise.resolve();

  batcher.forgetIfMoved('entry-2');
  batcher.update({
    changes: { sort: 'size' },
    commit: router.commit,
    fromKey: 'entry-2',
    initialState: null,
  });
  await Promise.resolve();

  expect(router.commits.at(-1)?.params.toString()).toBe('sort=size');
});
