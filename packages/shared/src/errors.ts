/** Returns an error's own message, or anything else that was thrown, as text. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What Electron puts before the message of an error thrown in the main process. */
const ELECTRON_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/u;

/** Why a window's call to the main process failed, without what Electron adds to the message. */
export function mainProcessErrorMessage(error: unknown): string {
  return errorMessage(error).replace(ELECTRON_PREFIX, '');
}
