import type { ApplyContext } from '#notes/applying/apply-context';
import { applied, type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import { targetOf } from '#notes/applying/file-changes';
import type { TrashRunResult } from '#notes/applying/notes-library';
import type { TrashEntry, TrashPlan } from '@prism/shared';
import {
  checkTrashPlan,
  MODIFIED_TIME_TOLERANCE_MS,
  type NoteEdit,
  type OperationChange,
  type OperationTarget,
} from '@prism/sync';

type Trash = Extract<NoteEdit, { kind: 'trash' }>;

/**
 * Moves what a Trash note planned into Prism's Trash, in a few steps:
 *
 * 1. Plan the note's scope again from the catalog, as the device planned it from its own.
 * 2. Set the note aside if the plan now sends other entries to the Trash than the note planned,
 *    or if a file it planned has changed since, by its size and modified time in the catalog.
 * 3. Run the plan, moving each entry into Prism's Trash with a rename.
 *
 * A note a crash cut off midway has moved some of its entries already, so its plan no longer
 * matches; it runs again on what is left of what it planned, and nothing else.
 */
export async function applyTrash(context: ApplyContext, trash: Trash): Promise<EditOutcome> {
  const plan = await context.library.planTrash(trash.scope);
  if (context.wasInterrupted) {
    return runPlan(context, trash, onlyPlannedTargets(plan, trash));
  }
  const check = checkTrashPlan({ expandedPaths: plan.targets, trash });
  if (check.kind === 'set-aside') {
    const { missingNow, newSincePlan } = check;
    return setAside(
      'plan-changed',
      `What this covers changed since it was planned: ${newSincePlan.count} new, ${missingNow.count} gone.`,
    );
  }
  const changed = findChangedFile(plan, trash);
  if (changed) {
    return setAside('changed-outside', `“${changed}” changed since this was planned.`);
  }
  return runPlan(context, trash, plan);
}

/**
 * Runs the plan, and records what it moved for the operation log. A run that stops partway sets
 * the note aside with what it moved so far recorded, unless the library went away. Then the note
 * waits to run again on what is left, and what it moved so far is logged now, so each move is
 * logged once.
 */
async function runPlan(context: ApplyContext, trash: Trash, plan: TrashPlan): Promise<EditOutcome> {
  const { library } = context;
  const targets = await targetsBefore(context, [
    ...plan.moves.map((move) => move.id),
    ...plan.targets,
  ]);
  const run = await library.runTrash(plan, trash.scope);
  await addSidecarTargets(context, run, targets);
  const fileChanges = changesOf(run, targets);
  const { error } = run.summary;
  if (error === undefined) {
    return applied({ fileChanges });
  }
  if (!(await library.checkOnline())) {
    return { fileChanges, kind: 'wait', wait: { kind: 'library-offline' } };
  }
  return setAside('cannot-apply', error, { fileChanges });
}

/** What is at each path before the run moves it, as a move's or a Trash entry's target. */
async function targetsBefore(
  { library }: ApplyContext,
  paths: readonly string[],
): Promise<Map<string, OperationTarget>> {
  const targets = new Map<string, OperationTarget>();
  for (const path of paths) {
    const found = await library.look(path);
    if (found) {
      targets.set(
        path,
        targetOf(found, () => library.countFilesInside(path)),
      );
    }
  }
  return targets;
}

/**
 * Adds what each photo's sidecar is to `targets`. The plan doesn't name sidecars, so they are looked
 * at where the run put them, as a rename leaves a file's size and modified time as they were.
 */
async function addSidecarTargets(
  { library }: ApplyContext,
  run: TrashRunResult,
  targets: Map<string, OperationTarget>,
): Promise<void> {
  const landed = [
    ...run.movedOut,
    ...run.trashed.map(({ from, trashPath }) => ({ from, to: trashPath })),
  ];
  for (const { from, to } of landed) {
    const found = targets.has(from) ? null : await library.look(to);
    if (found) {
      targets.set(
        from,
        targetOf(found, () => 0),
      );
    }
  }
}

/** The run's moves out of folders, then its entries put in the Trash, in the order it made them. */
function changesOf(run: TrashRunResult, targets: Map<string, OperationTarget>): OperationChange[] {
  const changes: OperationChange[] = [];
  for (const { from, to } of run.movedOut) {
    const target = targets.get(from);
    if (target) {
      changes.push({ fromPath: from, kind: 'move', target, toPath: to });
    }
  }
  for (const { from, trashPath } of run.trashed) {
    const target = targets.get(from);
    if (target) {
      changes.push({ fromPath: from, kind: 'trash', target, trashPath });
    }
  }
  return changes;
}

/** `plan` with only the targets the note planned, and the moves out of them. */
function onlyPlannedTargets(plan: TrashPlan, trash: Trash): TrashPlan {
  const planned = new Set(trash.plannedEntries.map((entry) => entry.path));
  return { ...plan, targets: plan.targets.filter((target) => planned.has(target)) };
}

/**
 * The first planned file whose size or modified time in the catalog differs from what the note
 * saw, or `null` if none does. Folders are left out, as their times move with their contents.
 */
function findChangedFile(plan: TrashPlan, trash: Trash): string | null {
  const catalogEntries = new Map<string, TrashEntry>();
  for (const group of plan.groups) {
    for (const row of group.rows) {
      catalogEntries.set(row.entry.id, row.entry);
    }
  }
  for (const saw of trash.plannedEntries) {
    const now = catalogEntries.get(saw.path);
    if (!now || now.kind === 'directory' || now.size === null || now.modifiedMs === null) {
      continue;
    }
    const isSame =
      now.size === saw.sizeBytes &&
      Math.abs(now.modifiedMs - saw.modifiedTimeMs) <= MODIFIED_TIME_TOLERANCE_MS;
    if (!isSame) {
      return saw.path;
    }
  }
  return null;
}
