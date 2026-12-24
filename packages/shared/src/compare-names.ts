const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Orders two names as people expect, for a sort: a number in a name by its value, so “2” comes
 * before “10”, and letters whatever their case or accents.
 */
export function compareNames(left: string, right: string): number {
  return collator.compare(left, right);
}
