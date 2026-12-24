// An XMP packet's text as the bytes a file keeps, and back.
//
// A packet is wrapped in `<?xpacket begin…?>` and `<?xpacket end…?>`, with whitespace before
// the end that can be used up by an edit, so the packet keeps its length and nothing after it
// in the file has to move.

/** The whitespace left in a new packet, so later edits fit without moving anything. */
const NEW_PACKET_ROOM = 2048;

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

/** Whether `packet` is marked `end="r"`, as not to be edited where it is. */
export function isReadOnlyPacket(packet: string): boolean {
  return /<\?xpacket\s+end\s*=\s*["']r["']/u.test(packet);
}

/** `packet` marked as one that can be edited where it is, if it was marked otherwise. */
export function asWritablePacket(packet: string): string {
  const { body, room, tail } = splitAtEnd(packet);
  return isReadOnlyPacket(tail) ? `${body}${room}<?xpacket end='w'?>` : packet;
}

/** `packet` as UTF-8, with 2 KB of whitespace before its end, so later edits fit in place. */
export function encodePacketWithRoom(packet: string): Buffer {
  const { body, tail } = splitAtEnd(packet);
  const length = Buffer.byteLength(body) + 1 + Buffer.byteLength(tail) + NEW_PACKET_ROOM;
  return encodePacket(packet, length) ?? Buffer.from(packet);
}

/**
 * `packet` as UTF-8 for a place that can't be edited where it is, such as a PNG chunk, whose
 * checksum covers it: with no room for edits, and marked `end="r"`, read-only, as XMP asks.
 */
export function encodeReadOnlyPacket(packet: string): Buffer {
  const { body, tail } = splitAtEnd(packet);
  return Buffer.from(tail === '' ? body : `${body}\n<?xpacket end='r'?>`);
}
