import { APPLE_DOUBLE, indexFolderAttachments, ownersOf } from '#services/trash/attachments';
import { childrenOf, groupsOf } from '#services/trash/by-folder';
import { countConflicts, isConflict } from '#services/trash/conflicts';
import { addCounts, countOf, noCounts } from '#services/trash/counts';
import { decide } from '#services/trash/decisions';
import {
  type FolderContents,
  keepInPlace,
  merged,
  moved,
  type Outcome,
  type PlanOutput,
  reserveRow,
  rowOf,
  trashed,
  withContents,
  withRow,
} from '#services/trash/outcomes';
import type { PlanEntry } from '#services/trash/plan-entry';
import type { TrashChoices, TrashEntry, TrashPlan, TrashRow } from '@prism/shared';

/** What the planner reads and accumulates as it walks the tree. */
interface Planning {
  children: Map<string, PlanEntry[]>;
  choices: TrashChoices;
  /** Memoized conflict counts per folder so nested `only`/`keep` folders never re-walk subtrees. */
  conflictCounts: Map<string, number>;
  /** The folder whose matches are planned. */
  folderId: string;
  output: PlanOutput;
}

/**
 * Whether `folder`, which does not match, is left as it is, matches inside it and all: a plan of
 * the folder's own matches judges only what is directly in it.
 */
function isOutOfReach(planning: Planning, folder: PlanEntry) {
  return planning.choices.depth === 'direct' && folder.parentId === planning.folderId;
}

/** Inside a matching folder, whose contents go with it. */
interface Region {
  /** The matching folder, whose parent rescued entries move to. */
  matchingFolder: TrashEntry;
  /** Inside a conflict trashed with everything in it, so nothing here is a row. */
  hidesRows: boolean;
}

/** Why an entry may go: it `matches` on its own, or is `inside` a folder kept as a conflict. */
type Reason = 'inside' | 'matches';

/** Where in the tree the planner is. */
interface Context {
  region: Region | null;
  reason: Reason;
}

/** A conflict's row: it stays as `keep` says, goes as `trash` says, or moves out. */
function conflictOutcome(
  planning: Planning,
  entry: PlanEntry,
  region: Region,
  outcomes: { keep: () => Outcome; trash: () => Outcome },
): Outcome {
  const { output } = planning;
  const decided = decide(planning.choices, entry, 'conflict');
  const to = region.matchingFolder.parentId;
  const slot = reserveRow(output);
  const outcome =
    decided.decision === 'rescue'
      ? moved(output, entry, to)
      : (decided.decision === 'trash' ? outcomes.trash : outcomes.keep)();
  const row = rowOf(entry, { decided, outcome, reason: 'conflict', rescueTo: to });
  return { ...withRow(output, outcome, row, slot), conflicts: outcome.conflicts + 1 };
}

function mediaOutcome(planning: Planning, entry: PlanEntry, context: Context): Outcome {
  const { output } = planning;
  if (context.region) {
    if (context.region.hidesRows || !isConflict(entry)) {
      return trashed(output, entry);
    }
    return conflictOutcome(planning, entry, context.region, {
      keep: keepInPlace,
      trash: () => trashed(output, entry),
    });
  }
  if (!entry.matches) {
    return keepInPlace();
  }
  const decided = decide(planning.choices, entry, context.reason);
  const outcome = decided.decision === 'trash' ? trashed(output, entry) : keepInPlace();
  return withRow(output, outcome, rowOf(entry, { decided, outcome, reason: context.reason }));
}

/** A sidecar or AppleDouble file, which goes, or moves, only with what it belongs to. */
function attachmentOutcome(
  output: PlanOutput,
  file: PlanEntry,
  owners: readonly TrashEntry[],
  outcomes: Map<string, Outcome>,
): Outcome {
  const fates = owners.map((owner) => outcomes.get(owner.id));
  const [first] = fates;
  let outcome = keepInPlace();
  if (fates.every((fate) => fate?.leaves === 'trash')) {
    outcome = trashed(output, file);
  } else if (fates.every((fate) => fate?.leaves === 'move') && first?.moveTo !== undefined) {
    outcome = moved(output, file, first.moveTo);
  }
  if (outcome.leaves && first?.row) {
    first.row.attachments.push(file.id);
  }
  return outcome;
}

/** A file that alone keeps its folder from being left empty, as a RAW file can. */
function leftoverOutcome(planning: Planning, file: PlanEntry): Outcome {
  const decided = decide(planning.choices, file, 'leftover');
  const outcome = decided.decision === 'trash' ? trashed(planning.output, file) : keepInPlace();
  return withRow(planning.output, outcome, rowOf(file, { decided, outcome, reason: 'leftover' }));
}

/** What becomes of what is inside `folder`: folders and media first, which files follow. */
function contentsOf(planning: Planning, folder: TrashEntry, context: Context): FolderContents {
  const { output } = planning;
  const children = planning.children.get(folder.id) ?? [];
  const files: PlanEntry[] = [];
  const outcomes = new Map<string, Outcome>();
  let nonFileCount = 0;
  let othersLeave = true;
  for (const child of children) {
    if (child.kind === 'file') {
      files.push(child);
      continue;
    }
    nonFileCount += 1;
    const outcome =
      child.kind === 'directory'
        ? folderOutcome(planning, child, context)
        : mediaOutcome(planning, child, context);
    outcomes.set(child.id, outcome);
    if (outcome.leaves === null) {
      othersLeave = false;
    }
  }
  othersLeave = nonFileCount > 0 && othersLeave;
  let clutter = noCounts();
  if (files.length > 0) {
    const attachments = indexFolderAttachments(children);
    for (const file of files) {
      const owners = ownersOf(file, attachments);
      if (owners.length > 0) {
        outcomes.set(file.id, attachmentOutcome(output, file, owners, outcomes));
      } else if (context.region) {
        outcomes.set(file.id, trashed(output, file));
      } else if (file.name.startsWith(APPLE_DOUBLE)) {
        clutter = addCounts(clutter, countOf(file));
      } else {
        outcomes.set(file.id, othersLeave ? leftoverOutcome(planning, file) : keepInPlace());
      }
    }
  }
  const all = [...outcomes.values()];
  return {
    ...merged(all),
    anything: all.some((outcome) => outcome.leaves !== null),
    clutter,
    whole: all.every((outcome) => outcome.leaves !== null),
  };
}

/** Plans `folder`'s contents in `context` and collapses its targets if everything inside leaves. */
function planContents(
  planning: Planning,
  folder: TrashEntry,
  context: Context,
  collapse = true,
): Outcome {
  const targetsStart = planning.output.targets.length;
  const contents = contentsOf(planning, folder, context);
  const kept = collapse ? contents : { ...contents, whole: false };
  return withContents(planning.output, folder, kept, targetsStart);
}

/** A folder that matches: it goes with everything inside it, or only its own matches do. */
function matchingOutcome(planning: Planning, folder: PlanEntry, reason: Reason): Outcome {
  const { output } = planning;
  const decided = decide(planning.choices, folder, reason);
  const slot = reserveRow(output);
  if (decided.decision === 'trash') {
    const region = { hidesRows: false, matchingFolder: folder };
    const outcome = planContents(planning, folder, { reason, region });
    const row = rowOf(folder, { conflicts: outcome.conflicts, decided, outcome, reason });
    return withRow(output, { ...outcome, conflicts: 0 }, row, slot);
  }
  const outcome =
    decided.decision === 'only'
      ? planContents(planning, folder, { reason: 'matches', region: null })
      : keepInPlace();
  const conflicts = countConflicts(planning.children, planning.conflictCounts, folder.id);
  return withRow(
    output,
    { ...outcome, conflicts: 0 },
    rowOf(folder, { conflicts, decided, outcome, reason }),
    slot,
  );
}

/** A folder that does not match: what leaves inside it, or all of it if that leaves it empty. */
function nonMatchingOutcome(planning: Planning, folder: PlanEntry, reason: Reason): Outcome {
  const { output } = planning;
  const slot = reserveRow(output);
  const targetsStart = output.targets.length;
  const contents = contentsOf(planning, folder, { reason, region: null });
  // A rated folder that does not match was rated to keep, so it stays, however empty.
  if (folder.rating !== undefined || !contents.whole || !contents.anything) {
    return withContents(output, folder, { ...contents, whole: false }, targetsStart);
  }
  const decided = decide(planning.choices, folder, 'empty');
  const going = decided.decision === 'trash';
  // Going, it stands for everything inside it; kept, only the folder stays, emptied.
  if (going) {
    output.rows.length = slot;
  }
  const kept = going ? contents : { ...contents, whole: false };
  const outcome = withContents(output, folder, kept, targetsStart);
  const row = rowOf(folder, { decided, outcome, reason: 'empty' });
  return withRow(output, outcome, row, going ? undefined : slot);
}

function folderOutcome(planning: Planning, folder: PlanEntry, context: Context): Outcome {
  // A locked hidden folder stays untouched and invisible to the plan. Returning `keepInPlace()`
  // leaves `leaves: null`, so its parent's `contents.whole` stays `false` and bulk Trash can
  // never mark the parent empty or delete the hidden subfolder inside it.
  if (folder.lockedHidden) {
    return keepInPlace();
  }
  const { region, reason } = context;
  if (!region) {
    if (folder.matches) {
      return matchingOutcome(planning, folder, reason);
    }
    return isOutOfReach(planning, folder)
      ? keepInPlace()
      : nonMatchingOutcome(planning, folder, reason);
  }
  if (region.hidesRows || !isConflict(folder)) {
    return planContents(planning, folder, context);
  }
  return conflictOutcome(planning, folder, region, {
    // Kept, with what inside it matches on its own staying unless the person says otherwise.
    keep: () => planContents(planning, folder, { reason: 'inside', region: null }, false),
    trash: () => planContents(planning, folder, { reason, region: { ...region, hidesRows: true } }),
  });
}

/**
 * What moving the matches inside `folderId` to the Trash would do, of `entries`, everything
 * inside it in the order to show them, as `choices` decide each row. A matching folder goes
 * with everything inside it but its conflicts, which stay, go or move out of it, as decided. A
 * folder everything inside is leaving goes too. Files no view shows go with the photo they
 * belong to, or with their folder, and otherwise keep it unless decided otherwise.
 */
export function planTrash(
  folderId: string,
  entries: PlanEntry[],
  choices: TrashChoices,
): TrashPlan {
  const output: PlanOutput = { moves: [], rows: [], targets: [] };
  const planning: Planning = {
    children: childrenOf(entries),
    choices,
    conflictCounts: new Map(),
    folderId,
    output,
  };
  const root: TrashEntry = {
    id: folderId,
    kind: 'directory',
    modifiedMs: null,
    name: '',
    parentId: '',
    size: null,
  };
  const contents = contentsOf(planning, root, { reason: 'matches', region: null });
  return {
    groups: groupsOf(output.rows.filter((row): row is TrashRow => row !== null)),
    moves: output.moves,
    rescued: contents.rescued,
    targets: output.targets,
    totals: contents.counts,
  };
}
