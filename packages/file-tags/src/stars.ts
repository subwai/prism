/** A rating: a whole number of stars from one to five. */
export type Stars = 1 | 2 | 3 | 4 | 5;

const STARS: readonly Stars[] = [1, 2, 3, 4, 5];

/**
 * The stars `value` gives, as a file keeps them: a number or its text, rounded, so "3.5", which a
 * Matroska rating allows, is four stars. Anything else, such as 0, which XMP uses for "no
 * rating", or -1, for "rejected", is no rating.
 */
export function starsFrom(value: unknown): Stars | undefined {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) {
    return undefined;
  }
  return STARS.find((stars) => stars === Math.round(number));
}

/**
 * The percentage Windows keeps for `stars`, as its Explorer writes it: 1, 25, 50, 75 or 99. It
 * reads 1–12 as one star, 13–37 as two, 38–62 as three, 63–87 as four and 88–99 as five.
 */
export function percentOf(stars: Stars): number {
  const percents: Record<Stars, number> = { 1: 1, 2: 25, 3: 50, 4: 75, 5: 99 };
  return percents[stars];
}
