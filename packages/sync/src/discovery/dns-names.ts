/* oxlint-disable no-bitwise -- DNS marks a pointer to an earlier name in a length's top two bits. */

const MAX_POINTER_JUMPS = 16;
const MAX_LABEL_BYTES = 63;

/** Shortens text to at most `maxBytes` of UTF-8 without splitting a character. */
function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) {
    return text;
  }
  let end = maxBytes;
  // Bytes of the form `10xxxxxx` continue a character, so walk back to where one starts.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end).toString('utf8');
}

/** Shortens text to what fits in one label, the part of a DNS name between two dots. */
export function truncateDnsLabel(label: string): string {
  return truncateUtf8(label, MAX_LABEL_BYTES);
}

/**
 * Encodes text after a byte that holds its length, as DNS writes the parts of a name and the
 * entries of a TXT record, shortening it to at most `maxBytes`.
 */
export function encodeText(text: string, maxBytes: number): Buffer {
  const bytes = Buffer.from(truncateUtf8(text, maxBytes), 'utf8');
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

/** Encodes a dotted name, such as `nas.local`, as DNS writes it: its labels, then a zero. */
export function encodeDomainName(domain: string): Buffer {
  const labels = domain.split('.').filter((label) => label.length > 0);
  return Buffer.concat([
    ...labels.map((label) => encodeText(label, MAX_LABEL_BYTES)),
    Buffer.from([0]),
  ]);
}

/** Reads a DNS domain name starting at `offset`, following RFC 1035 compression pointers safely. */
export function readDomainName(
  buffer: Buffer,
  offset: number,
): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let cursor = offset;
  let nextOffset = -1;
  let jumps = 0;

  while (cursor < buffer.length) {
    const length = buffer[cursor] ?? 0;
    if (length === 0) {
      if (nextOffset === -1) {
        nextOffset = cursor + 1;
      }
      return { name: labels.join('.'), nextOffset };
    }
    if ((length & 0xc0) === 0xc0) {
      if (cursor + 1 >= buffer.length) {
        return null;
      }
      jumps += 1;
      if (jumps > MAX_POINTER_JUMPS) {
        return null;
      }
      const pointer = ((length & 0x3f) << 8) | (buffer[cursor + 1] ?? 0);
      if (pointer >= buffer.length) {
        return null;
      }
      if (nextOffset === -1) {
        nextOffset = cursor + 2;
      }
      cursor = pointer;
      continue;
    }
    if ((length & 0xc0) !== 0) {
      return null;
    }
    const labelStart = cursor + 1;
    const labelEnd = labelStart + length;
    if (labelEnd > buffer.length) {
      return null;
    }
    labels.push(buffer.subarray(labelStart, labelEnd).toString('utf8'));
    cursor = labelEnd;
  }
  return null;
}
