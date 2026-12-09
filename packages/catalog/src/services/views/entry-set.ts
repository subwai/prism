/**
 * A set of entry numbers as a byte per number, up to `largest`: views test thousands of entries
 * at a time against such sets, which a lookup in a typed array answers fastest.
 */
export function entrySetOf(numbers: Iterable<number>, largest: number): Uint8Array {
  const set = new Uint8Array(largest + 1);
  for (const entry of numbers) {
    set[entry] = 1;
  }
  return set;
}
