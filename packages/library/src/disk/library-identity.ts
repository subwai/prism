import { type VolumeIdentity, volumeIdentity } from '@prism/fs-native';
import { errorMessage } from '@prism/shared';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';

// "Missing is not empty": an unmounted drive, a drive letter that arrives late after a reboot, or
// an empty mount-point folder left behind must look offline to a host, never like an empty library
// whose photos were deleted. So a host checks the disk volume's serial or UUID and the root
// folder's own file ID, both kept in its private data. That writes nothing into the library, which
// a read-only host may not do.

export { type VolumeIdentity } from '@prism/fs-native';

/** Whether the library at the checked root matches what the host expects. */
export type LibraryIdentityResult = { kind: 'online' } | { kind: 'offline'; reason: string };

/**
 * Reads the disk volume identifier and root folder file ID of `root`, for a host to save in its
 * own private data as it is set up.
 */
export function readVolumeIdentity(root: string): Promise<VolumeIdentity> {
  return volumeIdentity(root);
}

/**
 * Checks whether `root` is still on the volume and is still the folder that `expected` names. A
 * missing folder, another volume, a replaced folder or a disk error returns
 * `{ kind: 'offline', reason }`, so the library pauses instead of treating the folder as empty.
 */
export async function checkLibraryIdentity(
  root: string,
  expected: VolumeIdentity,
): Promise<LibraryIdentityResult> {
  let actual: VolumeIdentity;
  try {
    actual = await volumeIdentity(root);
  } catch (error) {
    return {
      kind: 'offline',
      reason: isNotFoundOrNotAFolder(error)
        ? 'The library folder is not available.'
        : errorMessage(error),
    };
  }
  if (actual.volumeId !== expected.volumeId) {
    return {
      kind: 'offline',
      reason: 'The disk mounted at the library path does not match the expected volume.',
    };
  }
  if (actual.rootFileId !== expected.rootFileId) {
    return {
      kind: 'offline',
      reason: 'The folder at the library path is not the expected library root folder.',
    };
  }
  return { kind: 'online' };
}
