import type { ApplyContext } from '#notes/applying/apply-context';
import { applied, type EditOutcome, setAside } from '#notes/applying/edit-outcome';
import type { TrashEntry, TrashPlan } from '@prism/shared';
import { checkTrashPlan, MODIFIED_TIME_TOLERANCE_MS, type NoteEdit } from '@prism/sync';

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

async function runPlan(context: ApplyContext, trash: Trash, plan: TrashPlan) {
  const summary = await context.library.runTrash(plan, trash.scope);
  if (summary.error !== undefined) {
    throw new Error(summary.error);
  }
  return applied({});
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
