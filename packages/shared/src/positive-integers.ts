/**
 * The whole number from 1 up that `text` is written as, or `null` if it is anything else, such as
 * `0`, `007`, `1.5` or a number too large to hold exactly.
 */
export function parsePositiveInteger(text: string): number | null {
  const value = Number(text);
  return /^[1-9]\d*$/u.test(text) && Number.isSafeInteger(value) ? value : null;
}
