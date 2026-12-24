import type { FileState, OperationChange } from '@prism/sync';

/** The kinds of change that happen outside Prism (each carries its own `path`). */
export type OutsideChange = Extract<
  OperationChange,
  { kind: 'add-file' | 'add-folder' | 'change-file' | 'delete' }
>;

/** How a new outside event combines with one already waiting in the quiet-time buffer. */
type CoalescedChange =
  | { kind: 'drop' }
  | { change: OutsideChange; kind: 'replace' }
  | { kind: 'flush-then-keep' };

/**
 * Merges two successive outside changes to the same path while the first is still inside its
 * quiet window:
 * - A growing file copy (`add-file` → `change-file`) stays one `add-file` at its latest size.
 * - A temp file created and removed inside the window (`add-file` → `delete`) drops both.
 * - Repeated writes (`change-file` → `change-file`) keep the original `before` state.
 * - Save-via-replace (`delete` of a file → `add-file`) becomes a single `change-file`.
 */
export function coalesceOutsideChange(
  existing: OutsideChange,
  next: OutsideChange,
): CoalescedChange {
  switch (existing.kind) {
    case 'add-file': {
      if (next.kind === 'delete') {
        return { kind: 'drop' };
      }
      if (next.kind === 'change-file') {
        return {
          change: { file: next.after, kind: 'add-file', path: existing.path },
          kind: 'replace',
        };
      }
      if (next.kind === 'add-file') {
        return { change: next, kind: 'replace' };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'change-file': {
      if (next.kind === 'change-file') {
        return replaceWithWrite(next.path, { after: next.after, before: existing.before });
      }
      if (next.kind === 'add-file') {
        return replaceWithWrite(next.path, { after: next.file, before: existing.before });
      }
      if (next.kind === 'delete') {
        return {
          change: {
            kind: 'delete',
            path: existing.path,
            target: { file: existing.before, kind: 'file' },
          },
          kind: 'replace',
        };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'add-folder': {
      if (next.kind === 'delete') {
        return { kind: 'drop' };
      }
      if (next.kind === 'add-folder') {
        return { change: existing, kind: 'replace' };
      }
      return { kind: 'flush-then-keep' };
    }
    case 'delete': {
      if (existing.target.kind === 'file' && next.kind === 'add-file') {
        return replaceWithWrite(next.path, { after: next.file, before: existing.target.file });
      }
      return { kind: 'flush-then-keep' };
    }
    default: {
      return existing satisfies never;
    }
  }
}

/** One write that takes the file at `path` from `before` to `after`. */
function replaceWithWrite(
  path: string,
  { after, before }: { after: FileState; before: FileState },
): CoalescedChange {
  const change: OutsideChange = { after, before, changedRanges: null, kind: 'change-file', path };
  return { change, kind: 'replace' };
}
