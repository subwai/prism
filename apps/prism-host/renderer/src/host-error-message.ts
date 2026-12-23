import { errorMessage } from '@prism/shared';

/** What Electron puts before the message of an error thrown in the main process. */
const ELECTRON_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/u;

/** Why a call to the host failed, in the host's own words, without what Electron adds to it. */
export function hostErrorMessage(error: unknown): string {
  return errorMessage(error).replace(ELECTRON_PREFIX, '');
}
