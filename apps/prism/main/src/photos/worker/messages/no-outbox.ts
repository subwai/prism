import type { OutboxAPI } from '@prism/shared';

/**
 * The outbox calls of a folder library's worker. A folder library writes its edits straight into
 * the files, so it has no outbox and nothing is ever set aside.
 */
export const NO_OUTBOX: Pick<OutboxAPI, 'dismissSetAsideEdits' | 'setAsideEdits'> = {
  dismissSetAsideEdits: () => Promise.resolve(),
  setAsideEdits: () => Promise.resolve([]),
};
