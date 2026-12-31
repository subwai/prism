import {
  buildNamespaces,
  isNameStartChar,
  type ParsedStartTag,
  parseStartTag,
  resolveAttributes,
  resolveElementName,
  unescapeXml,
  type XmlElement,
} from '#xml/tags';

interface OpenElement {
  element: XmlElement;
  rawName: string;
}

const MAX_XML_DEPTH = 64;

const BUILTIN_NAMESPACES: ReadonlyMap<string, string> = new Map([
  ['xml', 'http://www.w3.org/XML/1998/namespace'],
]);

/**
 * Parses an XML/XMP document into namespace-resolved root elements in a single linear pass.
 *
 * Accepts standalone `.xmp` sidecar text and embedded XMP packets (with leading headers,
 * UTF-8 BOMs, `<?xpacket?>` wrappers, or trailing padding). Returns whatever well-formed
 * elements were parsed without throwing on malformed input.
 */
export function parseXml(source: string): XmlElement[] {
  const roots: XmlElement[] = [];
  const stack: OpenElement[] = [];
  const { length } = source;
  let cursor = findXmlStart(source);

  while (cursor < length) {
    const tagStart = source.indexOf('<', cursor);
    if (tagStart === -1) {
      break;
    }

    appendTextIfInsideElement(stack, source, cursor, tagStart);
    cursor = tagStart;

    const nextChar = source[cursor + 1];
    if (nextChar === undefined) {
      break;
    }

    if (nextChar === '?') {
      const endIndex = source.indexOf('?>', cursor + 2);
      if (endIndex === -1) {
        break;
      }
      cursor = endIndex + 2;
      continue;
    }

    if (nextChar === '!') {
      const skipped = skipSpecialMarkup(source, cursor, stack);
      if (skipped === -1) {
        break;
      }
      cursor = skipped;
      continue;
    }

    if (nextChar === '/') {
      const endIndex = source.indexOf('>', cursor + 2);
      if (endIndex === -1) {
        break;
      }
      closeElement(stack, source.slice(cursor + 2, endIndex).trim(), {
        contentEnd: cursor,
        end: endIndex + 1,
      });
      cursor = endIndex + 1;
      continue;
    }

    if (!isNameStartChar(nextChar)) {
      cursor += 1;
      continue;
    }

    const parsedTag = parseStartTag(source, cursor + 1);
    if (parsedTag === undefined) {
      break;
    }
    pushParsedElement(roots, stack, parsedTag, cursor);
    cursor = parsedTag.nextCursor;
  }

  return roots;
}

function appendTextIfInsideElement(
  stack: readonly OpenElement[],
  source: string,
  start: number,
  end: number,
): void {
  if (end <= start || stack.length === 0) {
    return;
  }
  const top = stack.at(-1);
  if (top !== undefined) {
    top.element.text += unescapeXml(source.slice(start, end));
  }
}

function pushParsedElement(
  roots: XmlElement[],
  stack: OpenElement[],
  parsedTag: ParsedStartTag,
  start: number,
): void {
  const parentNamespaces = stack.at(-1)?.element.namespaces ?? BUILTIN_NAMESPACES;
  const namespaces = buildNamespaces(parentNamespaces, parsedTag.rawAttributes);
  const { localName, namespace } = resolveElementName(parsedTag.rawName, namespaces);
  const attributes = resolveAttributes(parsedTag.rawAttributes, namespaces);

  const element: XmlElement = {
    attributes,
    children: [],
    localName,
    namespace,
    namespaces,
    position: {
      contentEnd: null,
      end: parsedTag.isSelfClosing ? parsedTag.nextCursor : null,
      start,
      startTagEnd: parsedTag.nextCursor,
    },
    text: '',
  };

  const parent = stack.at(-1);
  if (parent === undefined) {
    roots.push(element);
  } else {
    parent.element.children.push(element);
  }

  if (!parsedTag.isSelfClosing && stack.length < MAX_XML_DEPTH) {
    stack.push({ element, rawName: parsedTag.rawName });
  }
}

/** Skips any BOM or leading embedded-packet header (such as JPEG APP1's XMP URI prefix). */
function findXmlStart(source: string): number {
  const firstTag = source.indexOf('<');
  return firstTag === -1 ? source.length : firstTag;
}

function skipSpecialMarkup(source: string, cursor: number, stack: readonly OpenElement[]): number {
  if (source.startsWith('<!--', cursor)) {
    const endIndex = source.indexOf('-->', cursor + 4);
    return endIndex === -1 ? -1 : endIndex + 3;
  }

  if (source.startsWith('<![CDATA[', cursor)) {
    const endIndex = source.indexOf(']]>', cursor + 9);
    if (endIndex === -1) {
      return -1;
    }
    const top = stack.at(-1);
    if (top !== undefined) {
      top.element.text += source.slice(cursor + 9, endIndex);
    }
    return endIndex + 3;
  }

  const endIndex = source.indexOf('>', cursor + 2);
  return endIndex === -1 ? -1 : endIndex + 1;
}

function closeElement(
  stack: OpenElement[],
  closingName: string,
  endTag: { contentEnd: number; end: number },
): void {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const open = stack[index];
    if (open?.rawName === closingName) {
      Object.assign(open.element.position, endTag);
      stack.length = index;
      return;
    }
  }
}
