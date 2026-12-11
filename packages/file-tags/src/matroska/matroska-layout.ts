import {
  CRC32_ID,
  type Element,
  parseElements,
  readElement,
  readUnsigned,
  VOID_ID,
} from '#matroska/ebml';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// Where a Matroska or WebM file's tags are. The file is laid out as EBML elements (see
// `ebml.ts`): an EBML header and then a Segment, whose elements are the SeekHead (an index of
// where the other top-level elements are), Info, Tracks, the Clusters that hold the frames, Cues,
// and Tags. Only the elements before the first Cluster, and what the SeekHead points at, are
// read: a long video has thousands of Clusters.

/** The IDs of the elements this package reads or writes. */
export const MATROSKA_IDS = {
  cluster: 0x1f_43_b6_75,
  ebml: 0x1a_45_df_a3,
  seek: 0x4d_bb,
  seekHead: 0x11_4d_9b_74,
  seekId: 0x53_ab,
  seekPosition: 0x53_ac,
  segment: 0x18_53_80_67,
  simpleTag: 0x67_c8,
  tag: 0x73_73,
  tagName: 0x45_a3,
  tagString: 0x44_87,
  tags: 0x12_54_c3_67,
  targetTypeValue: 0x68_ca,
  targets: 0x63_c0,
} as const;
const IDS = MATROSKA_IDS;
/** How many of the Segment's first elements are read, looking for the SeekHead and Tags. */
const MAX_FIRST_ELEMENTS = 256;
/** How many Voids in a row count as room after an element, which keeps a read bounded. */
const MAX_VOIDS_IN_A_ROW = 16;
/** The largest SeekHead or Tags element read. */
const MAX_ELEMENT_BYTES = 1024 * 1024;

/** Where a Matroska file's tags are. */
export interface MatroskaLayout {
  segment: Element;
  /** The Segment's elements before its first Cluster. */
  firstElements: Element[];
  seekHead: Element | null;
  /** The Tags element, found among the first elements or through the SeekHead. */
  tags: Element | null;
}

/** A space in the file: from `start` up to `end`. */
export interface Space {
  start: number;
  end: number;
}

/** The data of `element`, refusing one larger than an element of tags would be. */
export async function readData(file: WindowedFile, element: Element): Promise<Buffer> {
  const length = element.end - element.dataStart;
  if (length > MAX_ELEMENT_BYTES) {
    refuse('An element of the file’s tags is larger than tags would be.');
  }
  return Buffer.from(await file.read(element.dataStart, length));
}

/** The data of each child of `data` with `id`. */
export function childrenWith(data: Buffer, id: number): Buffer[] {
  return parseElements(data)
    .filter((child) => child.id === id)
    .map((child) => data.subarray(child.dataStart, child.end));
}

/** Refuses data with a CRC-32 among its children, which an edit would make wrong. */
export function refuseChecksums(data: Buffer): void {
  if (parseElements(data).some((child) => child.id === CRC32_ID)) {
    refuse('The file’s tags are checked by a CRC-32, which this edit would make wrong.');
  }
}

/** Where the SeekHead with data `data` says each element is, by ID, from the Segment's data. */
function seekPositions(data: Buffer): Map<number, number> {
  const positions = new Map<number, number>();
  for (const seek of childrenWith(data, IDS.seek)) {
    const [id] = childrenWith(seek, IDS.seekId);
    const [position] = childrenWith(seek, IDS.seekPosition);
    if (id && position) {
      positions.set(readUnsigned(id), readUnsigned(position));
    }
  }
  return positions;
}

/** The element at `position` in the Segment, if it is a Void. */
async function voidAt(file: WindowedFile, position: number, segment: Element) {
  if (position >= segment.end) {
    return null;
  }
  const element = await readElement(file, position, segment.end);
  return element.id === VOID_ID ? element : null;
}

/**
 * The space from `element`'s start to the end of the Voids right after it, which it can grow
 * into. An edit can leave several Voids in a row, such as a SeekHead's leftover room and the
 * Tags taken out after it, so they all count.
 */
export async function spaceOf(
  file: WindowedFile,
  layout: MatroskaLayout,
  element: Element,
): Promise<Space> {
  let { end } = element;
  for (let count = 0; count < MAX_VOIDS_IN_A_ROW; count += 1) {
    const after = await voidAt(file, end, layout.segment);
    if (!after) {
      break;
    }
    ({ end } = after);
  }
  return { end, start: element.start };
}

/** The Segment's elements before its first Cluster, stopping at one whose size is unknown. */
async function readFirstElements(file: WindowedFile, segment: Element): Promise<Element[]> {
  const elements: Element[] = [];
  let position = segment.dataStart;
  while (position < segment.end && elements.length < MAX_FIRST_ELEMENTS) {
    const element = await readElement(file, position, segment.end);
    if (element.id === IDS.cluster) {
      break;
    }
    elements.push(element);
    if (element.hasUnknownSize) {
      break;
    }
    position = element.end;
  }
  return elements;
}

/** The Tags element the SeekHead points at, if it does, and one is there. */
async function seekTags(file: WindowedFile, segment: Element, seekHead: Element) {
  const position = seekPositions(await readData(file, seekHead)).get(IDS.tags);
  if (position === undefined || segment.dataStart + position >= segment.end) {
    return null;
  }
  const found = await readElement(file, segment.dataStart + position, segment.end);
  return found.id === IDS.tags ? found : null;
}

/** Where `file`'s tags are, reading only the first elements and what the SeekHead points at. */
export async function readMatroskaLayout(file: WindowedFile): Promise<MatroskaLayout> {
  const header = await readElement(file, 0, file.size);
  if (header.id !== IDS.ebml) {
    refuse('The file doesn’t start as a Matroska file does.');
  }
  const segment = await readElement(file, header.end, file.size);
  if (segment.id !== IDS.segment) {
    refuse('The file has no Segment after its header.');
  }
  const firstElements = await readFirstElements(file, segment);
  const seekHead = firstElements.find((element) => element.id === IDS.seekHead) ?? null;
  const tags =
    firstElements.find((element) => element.id === IDS.tags) ??
    (seekHead && (await seekTags(file, segment, seekHead)));
  return { firstElements, seekHead, segment, tags };
}
