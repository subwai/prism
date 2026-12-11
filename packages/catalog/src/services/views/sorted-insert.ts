/**
 * Inserts a few items into a long list that is already sorted, without reading the whole list:
 * each item's place is found by a binary search, which reads about 21 of a list of two million.
 * Reading a key may cost a query, so `keyAt` is asked only for the places the search visits.
 */

/** What to insert, with the key it sorts by. */
export interface Insertion<Item, Key> {
  item: Item;
  key: Key;
}

/** A list sorted ascending by its keys, read one key at a time. */
export interface SortedList<Key> {
  length: number;
  keyAt: (index: number) => Key;
}

/**
 * The index before which `key` goes in `list`: after every key that sorts before it or equal to
 * it, so an inserted item follows what is already there.
 */
export function placeOf<Key>(
  list: SortedList<Key>,
  key: Key,
  compare: (left: Key, right: Key) => number,
): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (compare(list.keyAt(middle), key) <= 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/**
 * Where each of `insertions` goes in `list`, in the order to insert them: by place, and by key
 * among those at one place, each with the index of `list` it goes before.
 */
export function placesOf<Item, Key>(
  list: SortedList<Key>,
  insertions: Insertion<Item, Key>[],
  compare: (left: Key, right: Key) => number,
): { item: Item; place: number }[] {
  return insertions
    .map(({ item, key }) => ({ item, key, place: placeOf(list, key, compare) }))
    .toSorted((left, right) => left.place - right.place || compare(left.key, right.key))
    .map(({ item, place }) => ({ item, place }));
}
