import type { ViewState } from '@prism/shared';

/** What is asked about: a view, whose versions the worker tells of. */
interface VersionedView {
  getSnapshot: () => ViewState;
  /** Calls the listener as the worker tells of a new state; returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
}

/**
 * Settles once the worker has told of a version other than `version`. If the view closes first
 * it never does, but closing cancels the reads that wait for it.
 */
function versionAfter(view: VersionedView, version: number): Promise<null> {
  const { promise, resolve } = Promise.withResolvers<null>();
  const stop = view.subscribe(() => {
    if (view.getSnapshot().version !== version) {
      stop();
      resolve(null);
    }
  });
  return promise;
}

/**
 * Asks the worker something about `view` as of `version`, and returns the answer and the version
 * that gave it. The worker answers `null` when that version has gone, which means a newer one
 * exists, so it asks again as of the latest the window has been told of. If that has gone too,
 * news of the next is on its way, so it waits for it: taking `null` as the answer would empty the
 * view on screen for a moment.
 */
export async function askAtLatestVersion<Answer>(
  view: VersionedView,
  version: number,
  ask: (version: number) => Promise<Answer | null>,
): Promise<{ answer: Answer; version: number }> {
  for (let asked = version; ; asked = view.getSnapshot().version) {
    const answer = await ask(asked);
    if (answer !== null) {
      return { answer, version: asked };
    }
    if (asked === view.getSnapshot().version) {
      await versionAfter(view, asked);
    }
  }
}
