import type { AttributePosition, ElementPosition } from '#xml/positions';

/** A single namespace-resolved XML attribute. */
export interface XmlAttribute {
  /** Resolved namespace URI, or `''` for unprefixed attributes. */
  namespace: string;
  /** Attribute name without its prefix. */
  localName: string;
  /** Unescaped attribute value. */
  value: string;
  /** Where it is in the source. */
  position: AttributePosition;
}

/** A single namespace-resolved XML element node. */
export interface XmlElement {
  /** Resolved namespace URI, or `''` when no namespace is in scope. */
  namespace: string;
  /** Element name without its prefix. */
  localName: string;
  /** Non-`xmlns` attributes on this element. */
  attributes: XmlAttribute[];
  /** Direct child elements in document order. */
  children: XmlElement[];
  /** Concatenated unescaped direct text content of this element. */
  text: string;
  /** The prefixes bound where this element is, each with its namespace URI. */
  namespaces: ReadonlyMap<string, string>;
  /** Where it is in the source. */
  position: ElementPosition;
}

/** Raw name/value attribute pair prior to namespace resolution. */
export interface RawAttribute {
  /** Raw attribute name (possibly prefixed or `xmlns*`). */
  name: string;
  /** Unescaped attribute value. */
  value: string;
  /** Where it is in the source. */
  position: AttributePosition;
}

/** Parsed start or self-closing tag with cursor positioned after `>` or `/>`. */
export interface ParsedStartTag {
  /** Raw tag name as written in the XML source. */
  rawName: string;
  /** All attributes on the start tag, including `xmlns` declarations. */
  rawAttributes: RawAttribute[];
  /** True when the tag ended with `/>`. */
  isSelfClosing: boolean;
  /** Index immediately following the closing `>`. */
  nextCursor: number;
}

const MAX_UNICODE_CODE_POINT = 0x10_ff_ff;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};

/** Decodes standard XML named and numeric character references in `text`. */
export function unescapeXml(text: string): string {
  if (!text.includes('&')) {
    return text;
  }
  return text.replaceAll(
    /&(?<entity>#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/giu,
    (match, entity: string) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const codePoint = Number.parseInt(entity.slice(2), 16);
        return codePoint >= 0 && codePoint <= MAX_UNICODE_CODE_POINT
          ? String.fromCodePoint(codePoint)
          : match;
      }
      if (entity.startsWith('#')) {
        const codePoint = Math.trunc(Number(entity.slice(1)));
        return codePoint >= 0 && codePoint <= MAX_UNICODE_CODE_POINT
          ? String.fromCodePoint(codePoint)
          : match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    },
  );
}

/** Parses an XML start tag beginning at `startCursor` (the character after `<`). */
export function parseStartTag(source: string, startCursor: number): ParsedStartTag | undefined {
  const { length } = source;
  let cursor = startCursor;

  while (cursor < length && isNameChar(source[cursor])) {
    cursor += 1;
  }
  const rawName = source.slice(startCursor, cursor);
  if (rawName === '') {
    return undefined;
  }

  const rawAttributes: RawAttribute[] = [];

  while (cursor < length) {
    cursor = skipWhitespace(source, cursor);
    const current = source[cursor];
    if (current === undefined) {
      return undefined;
    }
    if (current === '>') {
      return { isSelfClosing: false, nextCursor: cursor + 1, rawAttributes, rawName };
    }
    if (current === '/' && source[cursor + 1] === '>') {
      return { isSelfClosing: true, nextCursor: cursor + 2, rawAttributes, rawName };
    }

    const attrResult = parseSingleAttribute(source, cursor);
    if (attrResult === undefined) {
      return undefined;
    }
    if (attrResult.attribute !== undefined) {
      rawAttributes.push(attrResult.attribute);
    }
    cursor = attrResult.nextCursor;
  }

  return undefined;
}

/** Merges any `xmlns` declarations in `rawAttributes` onto `parentNamespaces`. */
export function buildNamespaces(
  parentNamespaces: ReadonlyMap<string, string>,
  rawAttributes: readonly RawAttribute[],
): ReadonlyMap<string, string> {
  let updated: Map<string, string> | undefined;

  for (const attribute of rawAttributes) {
    if (attribute.name === 'xmlns') {
      updated ??= new Map(parentNamespaces);
      updated.set('', attribute.value);
    } else if (attribute.name.startsWith('xmlns:')) {
      const prefix = attribute.name.slice(6);
      if (prefix !== '') {
        updated ??= new Map(parentNamespaces);
        updated.set(prefix, attribute.value);
      }
    }
  }

  return updated ?? parentNamespaces;
}

/** Resolves an element's qualified name against in-scope `namespaces`. */
export function resolveElementName(
  rawName: string,
  namespaces: ReadonlyMap<string, string>,
): { namespace: string; localName: string } {
  const colonIndex = rawName.indexOf(':');
  if (colonIndex === -1) {
    return { localName: rawName, namespace: namespaces.get('') ?? '' };
  }
  return {
    localName: rawName.slice(colonIndex + 1),
    namespace: namespaces.get(rawName.slice(0, colonIndex)) ?? '',
  };
}

/** Resolves non-`xmlns` attributes against in-scope `namespaces`. */
export function resolveAttributes(
  rawAttributes: readonly RawAttribute[],
  namespaces: ReadonlyMap<string, string>,
): XmlAttribute[] {
  const resolved: XmlAttribute[] = [];

  for (const attribute of rawAttributes) {
    if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) {
      continue;
    }

    const colonIndex = attribute.name.indexOf(':');
    if (colonIndex === -1) {
      // Per the XML Namespaces specification, unprefixed attributes do not inherit default xmlns.
      resolved.push({
        localName: attribute.name,
        namespace: '',
        position: attribute.position,
        value: attribute.value,
      });
      continue;
    }

    resolved.push({
      localName: attribute.name.slice(colonIndex + 1),
      namespace: namespaces.get(attribute.name.slice(0, colonIndex)) ?? '',
      position: attribute.position,
      value: attribute.value,
    });
  }

  return resolved;
}

/** Returns `true` if `char` may begin an XML name. */
export function isNameStartChar(char: string | undefined): boolean {
  if (char === undefined) {
    return false;
  }
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 58 ||
    code >= 0xc0
  );
}

function parseSingleAttribute(
  source: string,
  startCursor: number,
): { attribute?: RawAttribute; nextCursor: number } | undefined {
  const { length } = source;
  let cursor = startCursor;
  while (cursor < length && isNameChar(source[cursor])) {
    cursor += 1;
  }
  const attrName = source.slice(startCursor, cursor);
  if (attrName === '') {
    // Skip unexpected punctuation rather than looping forever on corrupt XML.
    return { nextCursor: cursor + 1 };
  }

  cursor = skipWhitespace(source, cursor);
  if (source[cursor] !== '=') {
    return { nextCursor: cursor };
  }
  cursor = skipWhitespace(source, cursor + 1);

  const quote = source[cursor];
  if (quote !== '"' && quote !== "'") {
    return { nextCursor: cursor };
  }

  const valueStart = cursor + 1;
  const valueEnd = source.indexOf(quote, valueStart);
  if (valueEnd === -1) {
    return undefined;
  }

  return {
    attribute: {
      name: attrName,
      position: { start: startCursor, valueEnd, valueStart },
      value: unescapeXml(source.slice(valueStart, valueEnd)),
    },
    nextCursor: valueEnd + 1,
  };
}

function skipWhitespace(source: string, startCursor: number): number {
  let cursor = startCursor;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r') {
      break;
    }
    cursor += 1;
  }
  return cursor;
}

function isNameChar(char: string | undefined): boolean {
  if (char === undefined) {
    return false;
  }
  const code = char.codePointAt(0) ?? 0;
  return (
    isNameStartChar(char) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 46 ||
    code === 0xb7
  );
}
