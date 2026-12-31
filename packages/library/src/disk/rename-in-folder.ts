import { type FileMove, moveWithSidecar, SidecarMoveError } from '#disk/move-with-sidecar';
import { NAME_TOO_LONG, refusalMessages } from '#disk/refusal-messages';
import { isNameTaken } from '@prism/shared/fs-errors';
import path from 'node:path';

const FAILURE_MESSAGES: Partial<Record<string, string>> = {
  ...refusalMessages('rename'),
  ENAMETOOLONG: NAME_TOO_LONG,
};

function nameTakenError(name: string) {
  return new Error(`The name “${name}” is already taken. Choose a different name.`);
}

/**
 * Renames `source` within its folder, never replacing another file or folder, and a photo's
 * `sidecar` with it: if either can't be renamed, neither is. Returns whether a sidecar was renamed.
 */
export async function renameInFolder(
  source: string,
  name: string,
  sidecar: FileMove | null = null,
): Promise<boolean> {
  const target = path.join(path.dirname(source), name);
  if (target === source) {
    return false;
  }
  try {
    return await moveWithSidecar({ from: source, to: target }, sidecar);
  } catch (error) {
    if (isNameTaken(error)) {
      throw nameTakenError(error instanceof SidecarMoveError ? error.sidecarName : name);
    }
    const code = (error as NodeJS.ErrnoException).code ?? '';
    throw new Error(
      FAILURE_MESSAGES[code] ?? `It could not be renamed (${code || 'unknown error'}).`,
      {
        cause: error,
      },
    );
  }
}
