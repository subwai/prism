import {
  type FolderAttachments,
  indexFolderAttachments,
  ownersOf,
} from '#services/trash/attachments';
import { childrenOf } from '#services/trash/by-folder';
import { type PlanEntry, trashEntry } from '#services/trash/plan-entry';
import type { TrashFile, TrashFileList, TrashPlan } from '@prism/shared';

function fileOf(
  entry: PlanEntry,
  attachments: FolderAttachments<PlanEntry> | null,
  to?: string,
): TrashFile {
  const file: TrashFile = { entry: trashEntry(entry) };
  const [owner] = attachments ? ownersOf(entry, attachments) : [];
  if (owner) {
    file.owner = owner.name;
  }
  if (to !== undefined) {
    file.to = to;
  }
  return file;
}

/**
 * Every entry inside `folderId` that `plan` moves to the Trash, one by one: its targets and
 * everything inside those that are folders, but what moves out of them first. What moves out
 * is listed once, as it moves with what is inside it.
 */
export function listTrashFiles(
  folderId: string,
  entries: PlanEntry[],
  plan: TrashPlan,
): TrashFileList {
  const children = childrenOf(entries);
  const targets = new Set(plan.targets);
  const moves = new Map(plan.moves.map(({ id, to }) => [id, to]));
  const files: TrashFileList = { moved: [], trashed: [] };
  const visit = (parentId: string, trashed: boolean) => {
    const siblings = children.get(parentId) ?? [];
    let attachments: FolderAttachments<PlanEntry> | null = null;
    const attachmentsFor = (entry: PlanEntry) => {
      if (entry.kind !== 'file') {
        return null;
      }
      attachments ??= indexFolderAttachments(siblings);
      return attachments;
    };
    for (const entry of siblings) {
      const to = moves.get(entry.id);
      if (to !== undefined) {
        files.moved.push(fileOf(entry, attachmentsFor(entry), to));
        continue;
      }
      const goes = trashed || targets.has(entry.id);
      if (goes) {
        files.trashed.push(fileOf(entry, attachmentsFor(entry)));
      }
      if (entry.kind === 'directory') {
        visit(entry.id, goes);
      }
    }
  };
  visit(folderId, false);
  return files;
}
