import {
  type Element,
  encodeElement,
  encodeId,
  encodeSize,
  encodeUnsigned,
  fillSpace,
  parseElements,
  readUnsigned,
  VOID_ID,
  voidHeader,
} from '#ebml';
import {
  childrenWith,
  MATROSKA_IDS as IDS,
  type MatroskaLayout,
  readData,
  refuseChecksums,
  seekPositions,
  spaceOf,
} from '#matroska-layout';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// Where a Matroska file's Tags goes when it no longer fits where it was, as mkvpropedit does:
// into the Void after the SeekHead, or at the end of the Segment, with the SeekHead updated to
// point at it, or, in a file with no SeekHead, into a Void before the first Cluster. The new Tags
// is written before the old one is turned into a Void, so a write that stops partway leaves the
// file playing, with its old tags or its new ones.

/** A write of `bytes` at `position`. */
export interface Write {
  position: number;
  bytes: Buffer;
}

/** A Seek entry pointing at Tags, at `position` in the Segment's data. */
function tagsSeek(position: number): Buffer {
  const id = encodeElement(IDS.seekId, encodeId(IDS.tags));
  const at = encodeElement(IDS.seekPosition, encodeUnsigned(position));
  return encodeElement(IDS.seek, Buffer.concat([id, at]));
}

/** Whether the Seek entry with data `seek` points at Tags. */
function pointsAtTags(seek: Buffer): boolean {
  const [id] = childrenWith(seek, IDS.seekId);
  return id !== undefined && readUnsigned(id) === IDS.tags;
}

/**
 * The SeekHead's data, its entries kept but Tags', which points at `tagsPosition` in the Segment,
 * or is taken out with `null`.
 */
function editedSeekHead(seekHead: Buffer, tagsPosition: number | null): Buffer {
  refuseChecksums(seekHead);
  const seeks = parseElements(seekHead)
    .filter(
      (child) =>
        child.id !== IDS.seek || !pointsAtTags(seekHead.subarray(child.dataStart, child.end)),
    )
    .map((child) => seekHead.subarray(child.start, child.end));
  return Buffer.concat(tagsPosition === null ? seeks : [...seeks, tagsSeek(tagsPosition)]);
}

/** Where the SeekHead `seekHead`, encoded whole, says Tags is. */
function tagsPositionIn(seekHead: Buffer): number | undefined {
  const [element] = parseElements(seekHead);
  return element && seekPositions(seekHead.subarray(element.dataStart, element.end)).get(IDS.tags);
}

/**
 * The SeekHead, encoded whole, that points at a Tags right after it at `start`. Its length moves
 * where Tags starts, which can change its length, so it is worked out until it settles.
 */
function seekHeadBefore(seekData: Buffer, start: number, segment: Element): Buffer | null {
  let seekHead = encodeElement(IDS.seekHead, editedSeekHead(seekData, 0));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tagsStart = start + seekHead.length;
    seekHead = encodeElement(IDS.seekHead, editedSeekHead(seekData, tagsStart - segment.dataStart));
  }
  const settled = tagsPositionIn(seekHead) === start + seekHead.length - segment.dataStart;
  return settled ? seekHead : null;
}

/**
 * The writes that put a new Tags with data `tags` right after the SeekHead, in the Void that
 * follows it, with the SeekHead pointing at it, or `null` if they don't fit there.
 */
async function writesAfterSeekHead(file: WindowedFile, layout: MatroskaLayout, tags: Buffer) {
  const { seekHead, segment } = layout;
  if (!seekHead) {
    return null;
  }
  const space = await spaceOf(file, layout, seekHead);
  const newSeekHead = seekHeadBefore(await readData(file, seekHead), space.start, segment);
  const tagsStart = space.start + (newSeekHead?.length ?? 0);
  const newTags = fillSpace(IDS.tags, tags, space.end - tagsStart);
  if (!newSeekHead || !newTags) {
    return null;
  }
  // Tags goes in first, inside what is still Void data, past a Void header of at most 9 bytes,
  // and the SeekHead after it. The space can be several Voids in a row, left by earlier edits,
  // so one Void is first written over all of them: then nothing Tags is written over is read.
  // A Tags that would start in that header goes in together with the SeekHead.
  if (tagsStart >= seekHead.end + 9) {
    return [
      { bytes: voidHeader(space.end - seekHead.end), position: seekHead.end },
      { bytes: newTags, position: tagsStart },
      { bytes: newSeekHead, position: space.start },
    ];
  }
  return [{ bytes: Buffer.concat([newSeekHead, newTags]), position: space.start }];
}

/**
 * The writes that put a new Tags with data `tags` at the end of the Segment, which must end the
 * file, with the Segment's size and the SeekHead updated, or `null` if they can't be. A Segment
 * of unknown size, as a recording leaves, is left alone: what follows its last Cluster may be
 * read as part of that Cluster.
 */
async function writesAtEnd(file: WindowedFile, layout: MatroskaLayout, tags: Buffer) {
  const { seekHead, segment } = layout;
  if (!seekHead || segment.hasUnknownSize || segment.end !== file.size) {
    return null;
  }
  const element = encodeElement(IDS.tags, tags);
  const newSize = segment.end + element.length - segment.dataStart;
  const size = encodeSize(newSize, segment.sizeLength);
  const space = await spaceOf(file, layout, seekHead);
  const seekData = editedSeekHead(await readData(file, seekHead), segment.end - segment.dataStart);
  const newSeekHead = fillSpace(IDS.seekHead, seekData, space.end - space.start);
  if (!size || !newSeekHead) {
    return null;
  }
  return [
    { bytes: element, position: segment.end },
    { bytes: size, position: segment.sizeStart },
    { bytes: newSeekHead, position: space.start },
  ];
}

/** The writes that put a new Tags in a Void before the first Cluster, for a file with no SeekHead. */
function writesInVoid(layout: MatroskaLayout, tags: Buffer): Write[] | null {
  if (layout.seekHead) {
    return null;
  }
  for (const element of layout.firstElements.filter((each) => each.id === VOID_ID)) {
    const bytes = fillSpace(IDS.tags, tags, element.end - element.start);
    if (bytes) {
      return [{ bytes, position: element.start }];
    }
  }
  return null;
}

/** The write that turns `element` into a Void of the same length. */
function voidOver(element: Element): Write {
  return { bytes: voidHeader(element.end - element.start), position: element.start };
}

/** The writes that put Tags with data `tags` somewhere new, then void the old one, if any. */
export async function writesForNewPlace(
  file: WindowedFile,
  layout: MatroskaLayout,
  tags: Buffer,
): Promise<Write[]> {
  const writes =
    (await writesAfterSeekHead(file, layout, tags)) ??
    (await writesAtEnd(file, layout, tags)) ??
    writesInVoid(layout, tags);
  if (!writes) {
    refuse('The file has no room for its tags that can be used without moving its frames.');
  }
  return layout.tags ? [...writes, voidOver(layout.tags)] : writes;
}

/** The writes that take Tags out: the SeekHead's entry first, then Tags itself. */
export async function writesForRemoval(
  file: WindowedFile,
  layout: MatroskaLayout,
  tags: Element,
): Promise<Write[]> {
  const { seekHead } = layout;
  if (!seekHead) {
    return [voidOver(tags)];
  }
  const space = await spaceOf(file, layout, seekHead);
  const data = editedSeekHead(await readData(file, seekHead), null);
  const bytes = fillSpace(IDS.seekHead, data, space.end - space.start);
  if (!bytes) {
    refuse('The file’s SeekHead can’t be rewritten where it is.');
  }
  return [{ bytes, position: space.start }, voidOver(tags)];
}
