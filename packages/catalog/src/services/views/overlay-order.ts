import type { CatalogDatabase } from '#database/catalog-database';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import { entrySortKey, type SortKey } from '#repositories/entries/sort-keys';
import type { PendingAdd } from '#repositories/outbox/adds';
import type { PendingCatalogEdit } from '#repositories/outbox/note-entries';
import { nameKey, parentKey } from '#repositories/queries/codes';
import type { Scope } from '#repositories/queries/scope';
import { type ViewChanges, viewNumberOfAdd } from '#services/outbox/overlay';
import { entrySetOf } from '#services/views/entry-set';
import { placesOf } from '#services/views/sorted-insert';
import { isSiteCount, type SortOrder } from '@prism/shared';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.

/** An entry an order gains from the outbox, and what it sorts by. */
interface Gained {
  entry: number;
  kind: number;
  key: SortKey;
}

/** What `overlayOrder` lays over one scope's order. */
export interface OrderOverlay {
  changes: ViewChanges;
  /** The pending adds into the scope's folders. */
  adds: PendingAdd[];
  scope: Scope;
  sort: SortOrder;
}

// Adds are files, which every order puts after folders.
const FILES_GROUP = 1;

/** Orders two keys as SQLite orders rows: `null` first, then numbers, then text. */
function compareKeys(left: SortKey, right: SortKey): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const [first, second] = [left[index] ?? null, right[index] ?? null];
    if (first === second) {
      continue;
    }
    if (first === null || second === null) {
      return first === null ? -1 : 1;
    }
    if (typeof first !== typeof second) {
      return typeof first === 'number' ? -1 : 1;
    }
    return first < second ? -1 : 1;
  }
  return 0;
}

/**
 * The largest of `numbers`, or 0. Not `Math.max(...numbers)`: a Trash note may take 200,000
 * entries, more than a call takes arguments.
 */
function largestOf(numbers: number[]) {
  let largest = 0;
  for (const number of numbers) {
    largest = Math.max(largest, number);
  }
  return largest;
}

/** What `sort` orders a pending add by, as `SortKey` says for the catalog's entries. */
function keyOfAdd(add: PendingAdd, { recursive, sort }: { recursive: boolean; sort: SortOrder }) {
  const number = viewNumberOfAdd(add.add);
  const name = nameKey(add.name);
  switch (sort) {
    case 'name': {
      if (!recursive) {
        return [FILES_GROUP, name, number];
      }
      // A folder the catalog has no row of yet sorts after the others.
      const folderKey = add.folderKey ?? parentKey(add.folderPath);
      return [FILES_GROUP, folderKey, add.folder ?? Number.MAX_SAFE_INTEGER, name, number];
    }
    case 'size': {
      return [FILES_GROUP, add.size, name, number];
    }
    default: {
      // Created, modified and taken: a new file has only its modification time.
      return [FILES_GROUP, add.modifiedMs, name, number];
    }
  }
}

/** What an order by name sorts a renamed entry by, under its new name. */
function keyOfRenamed(renamed: PendingCatalogEdit, recursive: boolean): SortKey {
  const name = nameKey(renamed.newName ?? '');
  return recursive
    ? [renamed.grp, renamed.folderKey, renamed.folder, name, renamed.entry]
    : [renamed.grp, name, renamed.entry];
}

/** The entries of `base` that stay, without those `isLeaving` says leave. */
function keptEntries(base: ScopeOrder, isLeaving: (entry: number) => boolean): ScopeOrder {
  const entries = new Int32Array(base.entries.length);
  const kinds = new Uint8Array(base.entries.length);
  const firstWithoutValue = base.entries.length - base.withoutValue;
  let length = 0;
  let withoutValue = 0;
  // A plain loop: a scope can hold millions of entries.
  for (let index = 0; index < base.entries.length; index += 1) {
    const entry = base.entries[index] ?? 0;
    if (isLeaving(entry)) {
      continue;
    }
    entries[length] = entry;
    kinds[length] = base.kinds[index] ?? 0;
    length += 1;
    if (index >= firstWithoutValue) {
      withoutValue += 1;
    }
  }
  return { entries: entries.subarray(0, length), kinds: kinds.subarray(0, length), withoutValue };
}

/** `order` with `gained` inserted where `keyAt` says each goes. */
function withGained(
  order: ScopeOrder,
  gained: Gained[],
  keyAt: (entry: number) => SortKey,
): ScopeOrder {
  const placed = placesOf(
    { keyAt: (index) => keyAt(order.entries[index] ?? 0), length: order.entries.length },
    gained.map((item) => ({ item, key: item.key })),
    compareKeys,
  );
  const length = order.entries.length + placed.length;
  const entries = new Int32Array(length);
  const kinds = new Uint8Array(length);
  let next = 0;
  let written = 0;
  const write = (entry: number, kind: number) => {
    entries[written] = entry;
    kinds[written] = kind;
    written += 1;
  };
  // A plain loop: a scope can hold millions of entries.
  for (let index = 0; index <= order.entries.length; index += 1) {
    for (; next < placed.length && placed[next]?.place === index; next += 1) {
      const { entry, kind } = (placed[next] as { item: Gained }).item;
      write(entry, kind);
    }
    if (index < order.entries.length) {
      write(order.entries[index] ?? 0, order.kinds[index] ?? 0);
    }
  }
  return { entries, kinds, withoutValue: order.withoutValue };
}

/** `order` with the adds at its end, among the entries without the value it sorts by. */
function withAddsLast(order: ScopeOrder, adds: PendingAdd[]): ScopeOrder {
  const entries = new Int32Array(order.entries.length + adds.length);
  const kinds = new Uint8Array(order.kinds.length + adds.length);
  entries.set(order.entries);
  kinds.set(order.kinds);
  let offset = order.entries.length;
  for (const add of adds) {
    entries[offset] = viewNumberOfAdd(add.add);
    kinds[offset] = add.kind;
    offset += 1;
  }
  return { entries, kinds, withoutValue: order.withoutValue + adds.length };
}

/**
 * `base`, a scope's order as the catalog has it, as this Mac's pending notes and adds leave it:
 * without the entries pending Trash notes take, with renamed entries placed by their new names in
 * an order by name, and with the pending adds where they will go. An order with nothing pending
 * is `base` itself, so the outbox costs a view nothing while it is empty.
 *
 * Adds are numbered below every catalog entry (see `viewNumberOfAdd`). An order by a site's count
 * puts them last, among the files without a count, as a new file has none.
 */
export function overlayOrder(
  db: CatalogDatabase,
  base: ScopeOrder,
  { adds, changes, scope, sort }: OrderOverlay,
): ScopeOrder {
  const byName = sort === 'name';
  const renamed = byName ? changes.renamed : [];
  if (changes.trashed.length === 0 && renamed.length === 0 && adds.length === 0) {
    return base;
  }
  const trashed = entrySetOf(changes.trashed, largestOf(changes.trashed));
  const renamedNumbers = new Set(renamed.map(({ entry }) => entry));
  const renamedHere = new Set<number>();
  const kept = keptEntries(base, (entry) => {
    if (trashed[entry] === 1) {
      return true;
    }
    if (renamedNumbers.has(entry)) {
      renamedHere.add(entry);
      return true;
    }
    return false;
  });
  if (isSiteCount(sort)) {
    return withAddsLast(kept, adds);
  }
  const { recursive } = scope;
  const gained: Gained[] = [
    ...renamed
      .filter(({ entry }) => renamedHere.has(entry))
      .map((edit) => ({ entry: edit.entry, key: keyOfRenamed(edit, recursive), kind: edit.kind })),
    ...adds.map((add) => ({
      entry: viewNumberOfAdd(add.add),
      key: keyOfAdd(add, { recursive, sort }),
      kind: add.kind,
    })),
  ];
  return withGained(kept, gained, (entry) => entrySortKey(db, { entry, recursive, sort }));
}
