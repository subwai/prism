import { formatHostActionError } from '#data/hosts/host-formatting';
import { type PendingAction, usePendingAction } from '@prism/design-system';

/** Runs a section's changes to a host, one at a time. */
export function useHostChange(): PendingAction {
  return usePendingAction(formatHostActionError);
}
