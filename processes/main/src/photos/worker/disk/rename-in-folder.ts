import { isNameTaken } from '#photos/worker/disk/fs-errors';
import { NAME_TOO_LONG, refusalMessages } from '#photos/worker/disk/refusal-messages';
import { moveWithoutReplacing } from '@prism/fs-native';
import path from 'node:path';

const FAILURE_MESSAGES: Partial<Record<string, string>> = {
  ...refusalMessages('rename'),
  ENAMETOOLONG: NAME_TOO_LONG,
};

function nameTakenError(name: string) {
  return new Error(`The name “${name}” is already taken. Choose a different name.`);
}

/** Renames `source` within its folder, never replacing another file or folder. */
export async function renameInFolder(source: string, name: string): Promise<void> {
  const target = path.join(path.dirname(source), name);
  if (target === source) {
    return;
  }
  try {
    await moveWithoutReplacing(source, target);
  } catch (error) {
    if (isNameTaken(error)) {
      throw nameTakenError(name);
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
