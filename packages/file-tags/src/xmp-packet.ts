import { refuse } from '#tags-error';

// XMP is the metadata Adobe defined and most apps write: an XML packet of RDF, in which each
// property belongs to a namespace, written with a prefix the packet binds to it, such as
// `xmlns:xmp='http://ns.adobe.com/xap/1.0/'` for `xmp:Rating`. A property is written either as
// an attribute of an `rdf:Description` element or as an element inside one, and the prefix can
// be any name, so both are looked for under every prefix bound to the namespace.
//
// A packet is wrapped in `<?xpacket begin…?>` and `<?xpacket end…?>`, with whitespace before
// the end that can be used up by an edit, so the packet keeps its length and nothing after it
// in the file has to move.

/** The namespaces of the properties this module reads and writes. */
const NAMESPACES = {
  dc: ['http://purl.org/dc/elements/1.1/'],
  // Windows and ExifTool write it without the final slash, and some apps with it.
  microsoftPhoto: ['http://ns.microsoft.com/photo/1.0', 'http://ns.microsoft.com/photo/1.0/'],
  // Prism's own, for what a site counted of a file, which whatever saved it may write.
  prismSite: ['https://github.com/subwai/prism/ns/site/1.0/'],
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

/** The whitespace left in a new packet, so later edits fit without moving anything. */
const NEW_PACKET_ROOM = 2048;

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

/** The prefixes `packet` binds to `namespace`. */
function prefixesOf(packet: string, namespace: Namespace): string[] {
  return NAMESPACES[namespace].flatMap((uri) =>
    [
      ...packet.matchAll(
        new RegExp(String.raw`xmlns:([\w.-]+)\s*=\s*(["'])${escapeForPattern(uri)}\2`, 'gu'),
      ),
    ].map((match) => match[1] ?? ''),
  );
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

/** `packet` without `property`, wherever and however it is written. */
function withoutProperty(packet: string, { namespace, name }: Property): string {
  let edited = packet;
  for (const prefix of prefixesOf(packet, namespace)) {
    edited = edited.replaceAll(attributePattern(prefix, name), '');
    if (edited.includes(`<${prefix}:${name}`)) {
      edited = edited.replaceAll(elementPattern(prefix, name), '');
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

/** A packet with no properties, to which an edit adds them. */
export function emptyPacket(): string {
  return EMPTY_PACKET;
}

/**
 * The text of the packet in `bytes`, UTF-8, without the zero bytes some apps pad it with, or
 * `null` if it isn't an XMP packet.
 */
export function decodePacket(bytes: Buffer): string | null {
  const text = bytes.toString('utf8').replace(/\0+$/u, '');
  return text.includes('<x:xmpmeta') || text.includes('<rdf:RDF') ? text : null;
}

const XML_WHITESPACE = new Set([' ', '\t', '\n', '\r']);

/**
 * `packet` split where its end starts: its text, the whitespace before its end that an edit
 * may use up, and its end, `<?xpacket end…?>`, empty if the packet isn't wrapped. XML's
 * whitespace is spaces, tabs and line breaks, one byte each in UTF-8.
 */
function splitAtEnd(packet: string) {
  const end = packet.lastIndexOf('<?xpacket end');
  const beforeEnd = end === -1 ? packet : packet.slice(0, end);
  let bodyEnd = beforeEnd.length;
  while (bodyEnd > 0 && XML_WHITESPACE.has(beforeEnd[bodyEnd - 1] ?? '')) {
    bodyEnd -= 1;
  }
  return {
    body: beforeEnd.slice(0, bodyEnd),
    room: beforeEnd.slice(bodyEnd),
    tail: end === -1 ? '' : packet.slice(end),
  };
}

/**
 * `packet` as exactly `length` bytes of UTF-8, or `null` if it doesn't fit. The whitespace
 * before its end grows or shrinks where it starts, right after the text, and keeps at least one
 * character, so everything from there to the end of the packet stays where it was, and an edit
 * changes only the bytes from its first change to where the whitespace starts.
 */
export function encodePacket(packet: string, length: number): Buffer | null {
  const { body, room, tail } = splitAtEnd(packet);
  const roomLength = length - Buffer.byteLength(body) - Buffer.byteLength(tail);
  if (roomLength < 1) {
    return null;
  }
  const whitespace = room === '' ? '\n' : room;
  const fitted =
    whitespace.length >= roomLength
      ? whitespace.slice(whitespace.length - roomLength)
      : whitespace.padStart(roomLength, ' ');
  return Buffer.from(`${body}${fitted}${tail}`);
}

/** `packet` as UTF-8, with 2 KB of whitespace before its end, so later edits fit in place. */
export function encodePacketWithRoom(packet: string): Buffer {
  const { body, tail } = splitAtEnd(packet);
  const length = Buffer.byteLength(body) + 1 + Buffer.byteLength(tail) + NEW_PACKET_ROOM;
  return encodePacket(packet, length) ?? Buffer.from(packet);
}
