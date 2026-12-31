import { SidecarMoveError } from '#disk/move-with-sidecar';
import { deviceOf, requireEntryAt } from '#disk/trash/entry-moves';
import type { PhotoLibrary } from '#library/library';
import { recordedSidecar } from '#sidecars/find-sidecar';
import { type EntryMove, moveEntry } from '#sidecars/move-entry';
import type { TrashDestination } from '#trash/destination';
import {
  errorMessage,
  joinEntryId,
  nameOf,
  parentIdOf,
  type TrashLocation,
  type TrashMove,
  type TrashPlan,
  type TrashProgress,
} from '@prism/shared';
import { isNameTaken, isNotFound } from '@prism/shared/fs-errors';
import path from 'node:path';

/** An entry a run put in the Trash. */
export interface TrashedEntry {
  id: string;
  /** Where the Trash put it. */
  landed: string;
  /** The photo's sidecar that went with it: its name beside the photo, and where the Trash put it. */
  sidecar?: { landed: string; name: string };
}

/** An entry a run moved out of a folder, by the IDs it had and has. */
interface RescuedEntry extends EntryMove {
  /** The move of the photo's sidecar, if it has one. */
  sidecar?: EntryMove;
}

/** What a run moved, as Undo needs it: entries to the Trash, and entries out of folders. */
export interface TrashRun {
  trashed: TrashedEntry[];
  moved: RescuedEntry[];
  /** The batch of Prism's Trash the entries went into, or `null` for the system's Trash. */
  batch: string | null;
}

/** What a run carries out, where it puts the entries, and whom it tells how far it has got. */
export interface TrashRunRequest {
  plan: TrashPlan;
  destination: TrashDestination;
  onProgress: (progress: TrashProgress) => void;
}

interface RunOutcome {
  run: TrashRun;
  skipped: number;
  error?: string;
}

/**
 * What one step of a run did: the entries it moved, how many it skipped because they were gone,
 * and why it stopped, if it stopped early.
 */
interface StepOutcome<Moved> {
  done: Moved[];
  skipped: number;
  error?: string;
}

/**
 * The path of `entryId`: its folder resolved inside the library, then the entry's own name, so a
 * run never follows a link to move what it points at.
 */
async function entryPath(library: PhotoLibrary, entryId: string) {
  return path.join(await library.resolve(parentIdOf(entryId)), nameOf(entryId));
}

/** Where `entryId` is on disk; see `entryPath`. Rejects if nothing is there. */
export async function locateEntry(library: PhotoLibrary, entryId: string) {
  const file = await entryPath(library, entryId);
  await requireEntryAt(file);
  return file;
}

/**
 * The first of `entryIds` on another volume than the library, such as a share mounted inside
 * it, or `null` if none is. Prism's Trash takes only what a rename can move into it, and
 * deleting for good must not reach a volume that may have a Trash of its own.
 */
async function findOnOtherVolume(library: PhotoLibrary, entryIds: string[]) {
  const dev = await deviceOf(library.root);
  for (const entryId of entryIds) {
    // `deviceOf` rejects too if nothing is there, so the entry is looked at only once.
    const entryDev = await entryPath(library, entryId)
      .then(deviceOf)
      .catch(() => null);
    if (entryDev !== null && entryDev !== dev) {
      return entryId;
    }
  }
  return null;
}

/** The start of the message a run stops with when `name` failed to go to `kind`. */
function failurePrefix(kind: TrashLocation['destination'], name: string) {
  return kind === 'delete' ? `Couldn’t delete “${name}”` : `Couldn’t move “${name}” to the Trash`;
}

// A run finds photos' sidecars in the catalog alone, as its plan was made from the catalog too.
// Looking for each on the disk as well would cost two more looks a photo, minutes for a large run
// on a share.

/**
 * Moves the rescued entry `move.id` out to `to`, inside the folder `move.to`, with a photo's
 * sidecar. Returns the sidecar's move, if it has one.
 */
async function moveOutOfFolder(library: PhotoLibrary, move: TrashMove, to: string) {
  const source = await locateEntry(library, move.id);
  const target = path.join(await library.resolve(move.to), nameOf(move.id));
  const sidecar = await recordedSidecar(library, move.id);
  try {
    const moved = await moveEntry(library, {
      files: { from: source, to: target },
      from: move.id,
      sidecar,
      to,
    });
    return moved?.sidecar ?? null;
  } catch (error) {
    if (isNameTaken(error)) {
      const takenName = error instanceof SidecarMoveError ? error.sidecarName : nameOf(move.id);
      throw new Error(
        `“${takenName}” is in ${move.to === '.' ? 'the top folder' : move.to} already.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * Moves the entries a plan rescues out of their folders, skipping those gone since the plan was
 * made. It stops at the first that fails.
 */
async function moveOutRescued(
  library: PhotoLibrary,
  moves: TrashMove[],
): Promise<StepOutcome<TrashRun['moved'][number]>> {
  const done: TrashRun['moved'] = [];
  let skipped = 0;
  for (const move of moves) {
    const to = joinEntryId(move.to, nameOf(move.id));
    try {
      const sidecar = await moveOutOfFolder(library, move, to);
      done.push({ from: move.id, to, ...(sidecar && { sidecar }) });
    } catch (error) {
      if (isNotFound(error)) {
        skipped += 1;
        continue;
      }
      return {
        done,
        error: `Couldn’t move “${nameOf(move.id)}” out: ${errorMessage(error)}`,
        skipped,
      };
    }
  }
  return { done, skipped };
}

/** What `putTargets` puts where, and whom it tells how far it has got. */
interface TargetsToPut {
  targets: string[];
  destination: TrashDestination;
  onProgress: (progress: TrashProgress) => void;
}

/**
 * Puts each of `targets` in `destination`, calling `onProgress` as each goes, and skipping those
 * gone since the plan was made. It stops at the first that fails.
 */
async function putTargets(
  library: PhotoLibrary,
  { targets, destination, onProgress }: TargetsToPut,
): Promise<StepOutcome<TrashRun['trashed'][number]>> {
  const done: TrashRun['trashed'] = [];
  let skipped = 0;
  const total = targets.length;
  for (const [index, entryId] of targets.entries()) {
    try {
      const file = await locateEntry(library, entryId);
      const name = (await recordedSidecar(library, entryId))?.name ?? null;
      const { landed, sidecarLanded } = await destination.put(file, name);
      done.push({
        id: entryId,
        landed,
        ...(name !== null &&
          sidecarLanded !== null && { sidecar: { landed: sidecarLanded, name } }),
      });
    } catch (error) {
      if (!isNotFound(error)) {
        return {
          done,
          error: `${failurePrefix(destination.kind, nameOf(entryId))}: ${errorMessage(error)}`,
          skipped,
        };
      }
      skipped += 1;
    }
    onProgress({ done: index + 1, total });
  }
  return { done, skipped };
}

/**
 * Moves the entries a plan rescues out of their folders, then the entries it trashes to
 * `destination`, calling `onProgress` as each goes. Entries gone since the plan was made are
 * left out. A rescue that fails stops the run before anything goes, as the folder it was
 * rescued from would take it along; a failure to trash stops it where it is. Nothing goes to
 * Prism's Trash or is deleted for good if any of it is on another volume than the library.
 */
export async function runTrashPlan(
  library: PhotoLibrary,
  { plan, destination, onProgress }: TrashRunRequest,
): Promise<RunOutcome> {
  const { batch } = destination;
  const onOtherVolume =
    destination.kind === 'system' ? null : await findOnOtherVolume(library, plan.targets);
  if (onOtherVolume) {
    return {
      error: `“${nameOf(onOtherVolume)}” is on another disk than the folder, so nothing went.`,
      run: { batch, moved: [], trashed: [] },
      skipped: 0,
    };
  }
  const rescued = await moveOutRescued(library, plan.moves);
  if (rescued.error !== undefined) {
    return {
      error: rescued.error,
      run: { batch, moved: rescued.done, trashed: [] },
      skipped: rescued.skipped,
    };
  }
  const trashed = await putTargets(library, { destination, onProgress, targets: plan.targets });
  // Put Back still finds what went by its place in the batch if this last save fails.
  await destination.keepSaved().catch(() => null);
  return {
    ...(trashed.error === undefined ? {} : { error: trashed.error }),
    run: { batch, moved: rescued.done, trashed: trashed.done },
    skipped: rescued.skipped + trashed.skipped,
  };
}
