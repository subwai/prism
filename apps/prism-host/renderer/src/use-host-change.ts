import { type PendingAction, usePendingAction } from '@prism/design-system';
import { mainProcessErrorMessage } from '@prism/shared';

/** Runs a card's changes on the host, one at a time. */
export function useHostChange(): PendingAction {
  return usePendingAction(mainProcessErrorMessage);
}
