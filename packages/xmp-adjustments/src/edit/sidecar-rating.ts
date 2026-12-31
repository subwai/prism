import { parseXmpAdjustments } from '#parse/adjustments';
import type { Rating } from '#types';
import { parseXml } from '#xml/parse';
import { findRdfDescriptions, XMP_NAMESPACE } from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

// Writes a rating into a sidecar's XMP by changing only the characters of `xmp:Rating`. Everything
// else, such as Lightroom's edits, keeps its exact bytes: the XMP is never written out again from
// what the parser understood of it, as that would lose what it doesn't know.
//
// The bytes are read as Latin-1, in which every byte is one character. So a position in the text is
// a position in the file, and text in any language comes back byte for byte. XML's own markup, and
// all that is written here, is plain ASCII, which is the same in UTF-8.

/** A sidecar with nothing in it, to which a rating is added. */
const EMPTY_SIDECAR = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

/** A run of the text to replace. */
interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

/**
 * The bytes of `sidecar` with its photo rated `rating`, or with `null` not rated. Without a
 * `sidecar`, the bytes of a new one that holds only the rating. Throws if the sidecar isn't XMP it
 * can change safely.
 */
export function withSidecarRating(sidecar: Buffer | null, rating: Rating | null): Buffer {
  const before = sidecar ?? Buffer.from(EMPTY_SIDECAR);
  const text = before.toString('latin1');
  const descriptions = findRdfDescriptions(parseXml(text));
  const after = Buffer.from(applyEdits(text, ratingEdits(text, descriptions, rating)), 'latin1');
  requireOnlyRatingChanged({ after, before, rating });
  return after;
}

/** The edits that leave `rating` as the only `xmp:Rating` in `descriptions`. */
function ratingEdits(
  text: string,
  descriptions: readonly XmlElement[],
  rating: Rating | null,
): TextEdit[] {
  const edits: TextEdit[] = [];
  let isWritten = rating === null;
  /** Puts the rating where the value from `start` to `end` is, or removes the `whole` property. */
  const change = (value: { start: number; end: number } | null, whole: TextEdit) => {
    if (rating !== null && value !== null) {
      edits.push({ ...value, replacement: String(rating) });
      isWritten = true;
    } else {
      edits.push(whole);
    }
  };

  for (const { attributes, children } of descriptions) {
    for (const { position } of attributes.filter((attribute) => isRating(attribute))) {
      const { start, valueEnd, valueStart } = position;
      change({ end: valueEnd, start: valueStart }, removal(text, start, valueEnd + 1));
    }
    for (const { position } of children.filter((child) => isRating(child))) {
      const { contentEnd, end, start, startTagEnd } = position;
      if (end === null) {
        throw new Error('Its XMP is cut short.');
      }
      change(
        contentEnd === null ? null : { end: contentEnd, start: startTagEnd },
        removal(text, start, end),
      );
    }
  }
  return isWritten ? edits : [...edits, newRating(text, descriptions, String(rating))];
}

function isRating({ localName, namespace }: { localName: string; namespace: string }): boolean {
  return namespace === XMP_NAMESPACE && localName === 'Rating';
}

/** Removes the text from `start` to `end`, and the whitespace before it. */
function removal(text: string, start: number, end: number): TextEdit {
  return { end, replacement: '', start: endBeforeSpace(text, start) };
}

/**
 * Where the whitespace just before `end` starts. Not `trimEnd`, which would also take the byte 0xA0
 * for a space, when it may be the end of a letter such as "à".
 */
function endBeforeSpace(text: string, end: number): number {
  let start = end;
  while (start > 0 && ' \t\r\n'.includes(text.charAt(start - 1))) {
    start -= 1;
  }
  return start;
}

/**
 * Adds the rating as an attribute at the end of a description's start tag: the first one where a
 * prefix is bound to the rating's namespace, or else the first one, with a prefix bound there.
 */
function newRating(text: string, descriptions: readonly XmlElement[], rating: string): TextEdit {
  const [first] = descriptions;
  if (first === undefined) {
    throw new Error('It isn’t XMP that Prism can change.');
  }
  for (const description of descriptions) {
    const prefix = prefixOfRating(description);
    if (prefix !== undefined) {
      return attributeAtEnd(text, description, ` ${prefix}:Rating="${rating}"`);
    }
  }
  const prefix = freePrefix(first);
  return attributeAtEnd(
    text,
    first,
    ` xmlns:${prefix}="${XMP_NAMESPACE}" ${prefix}:Rating="${rating}"`,
  );
}

/** The prefix bound to the rating's namespace at `element`, if there is one. */
function prefixOfRating({ namespaces }: XmlElement): string | undefined {
  // An attribute with no prefix has no namespace, so the default namespace won't do.
  return [...namespaces].find(([prefix, uri]) => prefix !== '' && uri === XMP_NAMESPACE)?.[0];
}

/** `xmp`, or if the sidecar uses that for something else, `xmp2`, `xmp3`… */
function freePrefix({ namespaces }: XmlElement): string {
  let prefix = 'xmp';
  for (let number = 2; namespaces.has(prefix); number += 1) {
    prefix = `xmp${number}`;
  }
  return prefix;
}

function attributeAtEnd(text: string, { position }: XmlElement, attribute: string): TextEdit {
  const { startTagEnd } = position;
  const tagEnd = text.startsWith('/>', startTagEnd - 2) ? startTagEnd - 2 : startTagEnd - 1;
  const afterLastAttribute = endBeforeSpace(text, tagEnd);
  return { end: afterLastAttribute, replacement: attribute, start: afterLastAttribute };
}

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let edited = text;
  // From the last to the first, so the positions of those still to be made stay right.
  for (const { end, replacement, start } of edits.toSorted(
    (one, other) => other.start - one.start,
  )) {
    edited = edited.slice(0, start) + replacement + edited.slice(end);
  }
  return edited;
}

/** Reads `after` back, and throws unless it says `rating` and everything else `before` said. */
function requireOnlyRatingChanged(options: {
  after: Buffer;
  before: Buffer;
  rating: Rating | null;
}): void {
  const [before, after] = [options.before, options.after].map((bytes) => {
    const { adjustments } = parseXmpAdjustments(bytes.toString('utf8'), { source: 'sidecar' });
    const { metadata, ...settings } = adjustments;
    return {
      rating: metadata?.rating ?? null,
      rest: JSON.stringify([settings, metadata?.keywords]),
    };
  });
  if (after?.rating !== options.rating || after.rest !== before?.rest) {
    throw new Error('Its XMP couldn’t be changed safely.');
  }
}
