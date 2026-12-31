/** Where an attribute is in the XML source, as indexes into it. */
export interface AttributePosition {
  /** Its name's first character. */
  start: number;
  /** Its value's first character, after the quote. */
  valueStart: number;
  /** Just after its value, at the closing quote. */
  valueEnd: number;
}

/** Where an element is in the XML source, as indexes into it. */
export interface ElementPosition {
  /** The `<` of its start tag. */
  start: number;
  /** Just after the `>` of its start tag. */
  startTagEnd: number;
  /** The `<` of its end tag, or `null` if it has none: it is written `<a/>`, or never closed. */
  contentEnd: number | null;
  /** Just after the whole element, or `null` if it is never closed. */
  end: number | null;
}
