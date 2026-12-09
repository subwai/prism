/** A prime just under 2³¹, which keeps the running hash a whole number well within precision. */
const HASH_MODULUS = 2_147_483_647;

/** The golden ratio's fraction, whose multiples spread evenly between 0 and 1. */
const GOLDEN_FRACTION = (Math.sqrt(5) - 1) / 2;

/**
 * A number from 0 up to 1 that looks random but is the same for the same text every time, so
 * something can vary from item to item without changing as the item is drawn again.
 *
 * The text's characters are folded into one whole number. Names that differ by one letter, such
 * as `IMG_0001.jpg` and `IMG_0002.jpg`, give neighbouring numbers, so the number is then
 * multiplied by the golden ratio, keeping only the fraction: neighbours land far apart.
 */
export function stableFraction(text: string): number {
  let hash = 0;
  for (const character of text) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % HASH_MODULUS;
  }
  return (hash * GOLDEN_FRACTION) % 1;
}
