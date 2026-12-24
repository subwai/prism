import { refuse } from '#tags-error';

// XMP is the metadata Adobe defined and most apps write: an XML packet of RDF, in which each
// property belongs to a namespace, written with a prefix the packet binds to it, such as
// `xmlns:xmp='http://ns.adobe.com/xap/1.0/'` for `xmp:Rating`. A property is written either as
// an attribute of an `rdf:Description` element or as an element inside one, and the prefix can
// be any name, so both are looked for under every prefix bound to the namespace.
//
// How a packet's text is kept as bytes, with room for edits, is in `xmp-encoding.ts`.

/** Prism's own namespace, for what a site counted of a file. */
export const SITE_NAMESPACE = 'https://github.com/subwai/prism/ns/site/1.0/';

/** The namespaces of the properties this module reads and writes. */
const NAMESPACES = {
  dc: ['http://purl.org/dc/elements/1.1/'],
  // Windows and ExifTool write it without the final slash, and some apps with it.
  microsoftPhoto: ['http://ns.microsoft.com/photo/1.0', 'http://ns.microsoft.com/photo/1.0/'],
  // Whatever saved a file from a site may write it.
  prismSite: [SITE_NAMESPACE],
  xmp: ['http://ns.adobe.com/xap/1.0/'],
} as const;
type Namespace = keyof typeof NAMESPACES;

/** A property: its namespace, the prefix to bind it to if the packet has none, and its name. */
export interface Property {
  namespace: Namespace;
  prefix: string;
  name: string;
}

/** `xmp:Rating`, the stars from 1 to 5. */
export const RATING: Property = { name: 'Rating', namespace: 'xmp', prefix: 'xmp' };
/**
 * The rating as Windows' percentage, which ExifTool calls `XMP-microsoft:RatingPercent`: in the
 * packet it is `MicrosoftPhoto:Rating`, under Microsoft's namespace rather than XMP's.
 */
export const RATING_PERCENT: Property = {
  name: 'Rating',
  namespace: 'microsoftPhoto',
  prefix: 'MicrosoftPhoto',
};
/** A property of what a site counted, such as `prismSite:LikeCount`. */
function siteProperty(name: string): Property {
  return { name, namespace: 'prismSite', prefix: 'prismSite' };
}

/** How many liked, disliked and viewed a file on its site, the share who liked it, and when. */
export const SITE_LIKE_COUNT = siteProperty('LikeCount');
export const SITE_DISLIKE_COUNT = siteProperty('DislikeCount');
export const SITE_VIEW_COUNT = siteProperty('ViewCount');
export const SITE_APPROVAL_PERCENT = siteProperty('ApprovalPercent');
export const SITE_COUNTED_AT = siteProperty('CountedAt');

/** `dc:subject`, the keywords. */
const SUBJECT: Property = { name: 'subject', namespace: 'dc', prefix: 'dc' };

const EMPTY_PACKET = `<?xpacket begin='﻿' id='W5M0MpCehiHzreSzNTczkc9d'?>
<x:xmpmeta xmlns:x='adobe:ns:meta/'>
 <rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
  <rdf:Description rdf:about=''/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end='w'?>`;

function escapeForPattern(text: string) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** XML's escapes in `text` turned back into the characters they stand for. */
function unescapeXml(text: string) {
  const named: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };
  return text.replaceAll(
    /&(?<name>#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/giu,
    (escape, name: string) => {
      if (name.startsWith('#x') || name.startsWith('#X')) {
        return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
      }
      if (name.startsWith('#')) {
        return String.fromCodePoint(Number(name.slice(1)));
      }
      return named[name.toLowerCase()] ?? escape;
    },
  );
}

/** The prefixes `packet` binds to `namespace`, once each: a packet may bind one in many places. */
function prefixesOf(packet: string, namespace: Namespace): string[] {
  const bindings = NAMESPACES[namespace].flatMap((uri) => [
    ...packet.matchAll(
      new RegExp(String.raw`xmlns:([\w.-]+)\s*=\s*(["'])${escapeForPattern(uri)}\2`, 'gu'),
    ),
  ]);
  return [...new Set(bindings.map((match) => match[1] ?? ''))];
}

/** Finds `prefix:name` written as an attribute: `prefix:name='value'`, with the space before. */
function attributePattern(prefix: string, name: string) {
  return new RegExp(String.raw`\s${escapeForPattern(prefix)}:${name}\s*=\s*(["'])([^"']*)\1`, 'gu');
}

/** Finds `prefix:name` written as an element, with any whitespace before it. */
function elementPattern(prefix: string, name: string) {
  const tag = `${escapeForPattern(prefix)}:${name}`;
  // `(?<!\s)` anchors `\s*` to the start of a whitespace run, avoiding O(n²) backtracking over
  // the 2 KB padding at the end of an XMP packet when the element is absent.
  return new RegExp(String.raw`(?<!\s)\s*<${tag}(?:\s[^>]*)?>([\s\S]*?)</${tag}>`, 'gu');
}

/** The value of `property` in `packet`, as written, or `undefined` if it has none. */
export function readValue(packet: string, { namespace, name }: Property): string | undefined {
  for (const prefix of prefixesOf(packet, namespace)) {
    const found =
      attributePattern(prefix, name).exec(packet)?.[2] ??
      (packet.includes(`<${prefix}:${name}`)
        ? elementPattern(prefix, name).exec(packet)?.[1]
        : undefined);
    if (found !== undefined) {
      return unescapeXml(found.trim());
    }
  }
  return undefined;
}

/** Finds `prefix:name` written as an empty element, `<prefix:name/>`, with whitespace before it. */
function emptyElementPattern(prefix: string, name: string) {
  return new RegExp(String.raw`(?<!\s)\s*<${escapeForPattern(prefix)}:${name}(?:\s[^>]*)?/>`, 'gu');
}

/** `packet` without `property`, wherever and however it is written. */
function withoutProperty(packet: string, { namespace, name }: Property): string {
  let edited = packet;
  for (const prefix of prefixesOf(packet, namespace)) {
    edited = edited.replaceAll(attributePattern(prefix, name), '');
    if (edited.includes(`<${prefix}:${name}`)) {
      // Empty ones first, as the other pattern would take one for the start of a later element.
      edited = edited
        .replaceAll(emptyElementPattern(prefix, name), '')
        .replaceAll(elementPattern(prefix, name), '');
    }
  }
  return edited;
}

/** Finds the opening tag of an `rdf:Description`, up to its closing `>` or `/>`. */
const DESCRIPTION = /<rdf:Description\b[^>]*?(?=\/?>)/gu;

/** `packet` with `property` set to `value`, which must need no escaping, such as a number. */
function withProperty(packet: string, property: Property, value: string): string {
  const { namespace, name } = property;
  for (const prefix of prefixesOf(packet, namespace)) {
    const attribute = attributePattern(prefix, name);
    if (attribute.test(packet)) {
      return packet.replace(
        attributePattern(prefix, name),
        (_whole, quote: string) => ` ${prefix}:${name}=${quote}${value}${quote}`,
      );
    }
    if (packet.includes(`<${prefix}:${name}`)) {
      const element = elementPattern(prefix, name);
      if (element.test(packet)) {
        return packet.replace(elementPattern(prefix, name), (whole: string, old: string) =>
          whole.replace(`>${old}<`, `>${value}<`),
        );
      }
    }
  }
  return withNewAttribute(packet, property, value);
}

/**
 * `packet` with `property` added as an attribute of an `rdf:Description`: the one that binds a
 * prefix to its namespace, or else the first, binding its usual prefix there.
 */
function withNewAttribute(packet: string, { namespace, prefix, name }: Property, value: string) {
  const descriptions = [...packet.matchAll(DESCRIPTION)];
  if (descriptions.length === 0) {
    refuse('The file’s XMP has no description to add a property to.');
  }
  for (const description of descriptions) {
    const [bound] = prefixesOf(description[0], namespace);
    if (bound !== undefined) {
      return insertAt(packet, description, ` ${bound}:${name}='${value}'`);
    }
  }
  const [first] = descriptions;
  if (!first || new RegExp(String.raw`xmlns:${prefix}\s*=`, 'u').test(first[0])) {
    refuse(`The file’s XMP uses the prefix \`${prefix}\` for something else.`);
  }
  const [uri] = NAMESPACES[namespace];
  return insertAt(packet, first, ` xmlns:${prefix}='${uri}' ${prefix}:${name}='${value}'`);
}

/** `packet` with `text` inserted at the end of the tag `match` found. */
function insertAt(packet: string, match: RegExpExecArray | RegExpMatchArray, text: string) {
  const end = (match.index ?? 0) + match[0].length;
  return `${packet.slice(0, end)}${text}${packet.slice(end)}`;
}

/**
 * `packet` with `property` set to `value`, or with `null` taken out. `value` is a number or a
 * date, which needs no escaping. A packet that already says so comes back as it is, so an edit
 * that changes nothing writes nothing.
 */
export function withValue(
  packet: string,
  property: Property,
  value: number | string | null,
): string {
  if (readValue(packet, property) === (value === null ? undefined : String(value))) {
    return packet;
  }
  return value === null
    ? withoutProperty(packet, property)
    : withProperty(packet, property, String(value));
}

/** The keywords `packet` keeps in `dc:subject`, a list of them in an `rdf:Bag`. */
export function readSubjects(packet: string): string[] {
  const subjects: string[] = [];
  for (const prefix of prefixesOf(packet, SUBJECT.namespace)) {
    for (const match of packet.matchAll(attributePattern(prefix, SUBJECT.name))) {
      subjects.push(unescapeXml(match[2] ?? ''));
    }
    for (const [, list] of packet.matchAll(elementPattern(prefix, SUBJECT.name))) {
      const items = (list ?? '').matchAll(/<rdf:li(?:\s[^>]*)?>(?<item>[^<]*)<\/rdf:li>/gu);
      for (const { groups } of items) {
        subjects.push(unescapeXml((groups?.item ?? '').trim()));
      }
    }
  }
  return subjects.filter((subject) => subject !== '');
}

/** The characters XML 1.0 can't hold, not even escaped. */
// eslint-disable-next-line no-control-regex -- control characters are what it looks for
const NOT_IN_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u;

/** `text` as XML keeps it between two tags. */
function escapeXml(text: string): string {
  if (NOT_IN_XML.test(text)) {
    refuse('A keyword holds a character that XMP can’t keep.');
  }
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** `packet` with `keywords` as its whole `dc:subject`, or without one if there are none. */
export function withSubjects(packet: string, keywords: string[]): string {
  const without = withoutProperty(packet, SUBJECT);
  if (keywords.length === 0) {
    return without;
  }
  const items = keywords.map((keyword) => `<rdf:li>${escapeXml(keyword)}</rdf:li>`).join('');
  // It binds `dc` itself, so it is right whatever the packet uses that prefix for elsewhere.
  const [uri] = NAMESPACES.dc;
  const element = `\n   <dc:subject xmlns:dc='${uri}'><rdf:Bag>${items}</rdf:Bag></dc:subject>`;
  const [first] = without.matchAll(DESCRIPTION);
  if (!first) {
    refuse('The file’s XMP has no description to add keywords to.');
  }
  const tagEnd = first.index + first[0].length;
  const isEmptyElement = without.startsWith('/>', tagEnd);
  const inner = isEmptyElement ? `>${element}\n  </rdf:Description>` : `>${element}`;
  return without.slice(0, tagEnd) + inner + without.slice(tagEnd + (isEmptyElement ? 2 : 1));
}

/** A packet with no properties, to which an edit adds them. */
export function emptyPacket(): string {
  return EMPTY_PACKET;
}
