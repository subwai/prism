import { moveWithoutReplacing } from '@prism/fs-native';
import { errorMessage } from '@prism/shared';
import { errorCodeOf, isNotFound } from '@prism/shared/fs-errors';
import path from 'node:path';

// A photo's Lightroom edits can be in a sidecar, an `.xmp` file beside it that is paired with it by
// name. A photo moved without its sidecar would lose its edits, so the two move together or not at
// all.

/** Where a file is and where it goes, by full paths. */
export interface FileMove {
  from: string;
  to: string;
}

/** The path of `name` in the folder that holds `file`. */
export function besideFile(file: string, name: string): string {
  return path.join(path.dirname(file), name);
}

/** A photo's sidecar couldn't move, so the photo was put back where it was. */
export class SidecarMoveError extends Error {
  override readonly name = 'SidecarMoveError';
  /** The system's code for why, such as `EEXIST` for a name that is taken. */
  readonly code: string | undefined;

  constructor(
    /** The name the sidecar has where it couldn't go. */
    readonly sidecarName: string,
    cause: unknown,
  ) {
    super(`Its sidecar “${sidecarName}” couldn’t go with it: ${errorMessage(cause)}`, { cause });
    this.code = errorCodeOf(cause);
  }
}

/**
 * Moves the sidecar of a photo that just moved, with `moveSidecar`, and returns its result. If that
 * fails, `putPhotoBack` undoes the photo's move and this rejects with a `SidecarMoveError`. Returns
 * `null` if the sidecar is gone, which leaves nothing to move.
 */
export async function moveSidecarAfterPhoto<Result>(options: {
  moveSidecar: () => Promise<Result>;
  putPhotoBack: () => Promise<void>;
  sidecarName: string;
}): Promise<Result | null> {
  try {
    return await options.moveSidecar();
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    const failure = new SidecarMoveError(options.sidecarName, error);
    try {
      await options.putPhotoBack();
    } catch (backError) {
      throw new Error(
        `${failure.message} The photo moved, and couldn’t be put back: ${errorMessage(backError)}`,
        { cause: backError },
      );
    }
    throw failure;
  }
}

/**
 * Moves the file or folder `entry`, then a photo's `sidecar`, on the same volume and never replacing
 * another file. If the sidecar can't move, the photo goes back. Returns whether a sidecar moved.
 */
export async function moveWithSidecar(entry: FileMove, sidecar: FileMove | null): Promise<boolean> {
  await moveWithoutReplacing(entry.from, entry.to);
  // A photo renamed from `a.jpg` to `a.jpeg` keeps its `a.xmp`.
  if (!sidecar || sidecar.from === sidecar.to) {
    return false;
  }
  const moved = await moveSidecarAfterPhoto({
    moveSidecar: async () => {
      await moveWithoutReplacing(sidecar.from, sidecar.to);
      return true;
    },
    putPhotoBack: () => moveWithoutReplacing(entry.to, entry.from),
    sidecarName: path.basename(sidecar.to),
  });
  return moved !== null;
}
