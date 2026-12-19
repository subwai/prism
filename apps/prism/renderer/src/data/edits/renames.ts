import { movedId } from '@prism/shared';

/** Entries renamed in this window, old IDs to new ones, so views holding old IDs find them. */
export type Renames = ReadonlyMap<string, string>;

/** `renames` with `from` renamed to `to`. */
export function withRename(renames: Renames, from: string, to: string): Renames {
  const next = new Map(renames);
  // The old name is in use again, so it no longer leads anywhere.
  next.delete(to);
  next.set(from, to);
  return next;
}

/** Where `id` is now, following each rename that moved it. */
export function followRenames(renames: Renames, id: string): string {
  let current = id;
  let moved = true;
  for (let step = 0; moved && step < renames.size; step += 1) {
    moved = false;
    for (const [from, to] of renames) {
      const next = movedId(current, from, to);
      if (next !== current) {
        current = next;
        moved = true;
        break;
      }
    }
  }
  return current;
}
