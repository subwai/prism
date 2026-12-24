import {
  CRC32_ID,
  encodeElement,
  encodeUnsigned,
  fillSpace,
  parseElements,
  readUnsigned,
} from '#matroska/ebml';
import {
  childrenWith,
  MATROSKA_IDS as IDS,
  type MatroskaLayout,
  readData,
  readMatroskaLayout,
  refuseChecksums,
  spaceOf,
} from '#matroska/matroska-layout';
import { type Write, writesForNewPlace, writesForRemoval } from '#matroska/matroska-placement';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// The tags of Matroska and WebM files. Tags holds Tag elements, each with Targets, which say what
// it describes, and SimpleTags, each a name and a value. A Tag whose Targets name no track,
// edition, chapter or attachment, with `TargetTypeValue` 50, describes the whole file, and its
// SimpleTags are what this module reads and edits.
//
// Clusters, which hold the frames, are never read or moved: the Cues and the SeekHead point at
// them by their place in the Segment. An edit rewrites Tags where it is if it still fits there,
// with a Void after it for any room left, and otherwise moves it; see `matroska-placement.ts`.

/** The IDs of what a Tag's Targets can name, any of which makes it describe less than the file. */
const TARGET_UIDS = new Set([0x63_c5, 0x63_c9, 0x63_c4, 0x63_c6]);
/** `TargetTypeValue` for the whole file, and the value a Tag's Targets have by default. */
const WHOLE_FILE = 50;

/**
 * The values of the whole-file Tag's SimpleTags, by name. Several SimpleTags can have one name,
 * and their values are in the order the file gives them.
 */
export type MatroskaTags = Map<string, string[]>;

/** The SimpleTags of the whole-file Tag, by name, to set to a value or to take out with `null`. */
export type MatroskaChanges = Record<string, string | null>;

/** Whether the Tag with data `tag` describes the whole file. */
function isWholeFileTag(tag: Buffer): boolean {
  const [targets] = childrenWith(tag, IDS.targets);
  if (!targets) {
    return true;
  }
  const [type] = childrenWith(targets, IDS.targetTypeValue);
  const targetType = type ? readUnsigned(type) : WHOLE_FILE;
  const namesPart = parseElements(targets).some((child) => TARGET_UIDS.has(child.id));
  return targetType === WHOLE_FILE && !namesPart;
}

/** The name and value of the SimpleTag with data `simpleTag`. */
function simpleTagOf(simpleTag: Buffer): { name: string; value: string | undefined } {
  const [name] = childrenWith(simpleTag, IDS.tagName);
  const [value] = childrenWith(simpleTag, IDS.tagString);
  return { name: name?.toString('utf8') ?? '', value: value?.toString('utf8') };
}

/** The SimpleTags of the whole-file Tag in Tags data `tags`, by name. */
function wholeFileValues(tags: Buffer): MatroskaTags {
  const values: MatroskaTags = new Map();
  const tag = childrenWith(tags, IDS.tag).find((each) => isWholeFileTag(each));
  for (const simpleTag of tag ? childrenWith(tag, IDS.simpleTag) : []) {
    const { name, value } = simpleTagOf(simpleTag);
    if (value !== undefined) {
      values.set(name, [...(values.get(name) ?? []), value]);
    }
  }
  return values;
}

/** The SimpleTags of the whole-file Tag of the Matroska file `file`, by name. */
export async function readMatroskaTags(file: WindowedFile): Promise<MatroskaTags> {
  const { tags } = await readMatroskaLayout(file);
  return tags ? wholeFileValues(await readData(file, tags)) : new Map();
}

/** A SimpleTag naming `name` and holding `value`. */
function encodeSimpleTag(name: string, value: string): Buffer {
  const nameElement = encodeElement(IDS.tagName, Buffer.from(name));
  const valueElement = encodeElement(IDS.tagString, Buffer.from(value));
  return encodeElement(IDS.simpleTag, Buffer.concat([nameElement, valueElement]));
}

/** The SimpleTags `changes` sets. */
function newSimpleTags(changes: MatroskaChanges): Buffer[] {
  return Object.entries(changes).flatMap(([name, value]) =>
    value === null ? [] : [encodeSimpleTag(name, value)],
  );
}

/**
 * The Tag with data `tag`, with `changes` made to its SimpleTags, or `null` if it has none left.
 * Its other children, such as its Targets, are copied as they are.
 */
function editedTag(tag: Buffer, changes: MatroskaChanges): Buffer | null {
  refuseChecksums(tag);
  const isChanged = (child: { dataStart: number; end: number }) =>
    simpleTagOf(tag.subarray(child.dataStart, child.end)).name in changes;
  const kept = parseElements(tag)
    .filter((child) => child.id !== IDS.simpleTag || !isChanged(child))
    .map((child) => tag.subarray(child.start, child.end));
  const data = Buffer.concat([...kept, ...newSimpleTags(changes)]);
  return childrenWith(data, IDS.simpleTag).length > 0 ? encodeElement(IDS.tag, data) : null;
}

/** A whole-file Tag, with `TargetTypeValue` 50, holding the SimpleTags `changes` sets, if any. */
function newWholeFileTag(changes: MatroskaChanges): Buffer | null {
  const simpleTags = newSimpleTags(changes);
  if (simpleTags.length === 0) {
    return null;
  }
  const targetType = encodeElement(IDS.targetTypeValue, encodeUnsigned(WHOLE_FILE));
  const targets = encodeElement(IDS.targets, targetType);
  return encodeElement(IDS.tag, Buffer.concat([targets, ...simpleTags]));
}

/**
 * The data of Tags `tags`, or of a new one, with `changes` made to its whole-file Tag, which is
 * added if there is none. `null` if no Tag is left.
 */
function editedTags(tags: Buffer, changes: MatroskaChanges): Buffer | null {
  refuseChecksums(tags);
  const elements = parseElements(tags);
  const wholeFile = elements.find(
    (child) => child.id === IDS.tag && isWholeFileTag(tags.subarray(child.dataStart, child.end)),
  );
  const parts = elements.map((child) => {
    if (child !== wholeFile) {
      return tags.subarray(child.start, child.end);
    }
    return editedTag(tags.subarray(child.dataStart, child.end), changes) ?? Buffer.alloc(0);
  });
  const added = wholeFile ? null : newWholeFileTag(changes);
  const data = Buffer.concat(added ? [...parts, added] : parts);
  return childrenWith(data, IDS.tag).length > 0 ? data : null;
}

/** Whether `values`, all of one SimpleTag's, are only `value`, or none for `null`. */
function holdsOnly(values: string[], value: string | null): boolean {
  return value === null ? values.length === 0 : values.length === 1 && values[0] === value;
}

/**
 * Of `changes`, those the whole-file Tag in Tags data `tags` doesn't already match, so an edit
 * that changes nothing writes nothing.
 */
function changesNeeded(tags: Buffer, changes: MatroskaChanges): MatroskaChanges {
  const current = wholeFileValues(tags);
  return Object.fromEntries(
    Object.entries(changes).filter(([name, value]) => !holdsOnly(current.get(name) ?? [], value)),
  );
}

/** The write that puts Tags with data `tags` where the old Tags was, if it fits there. */
async function writeInPlace(file: WindowedFile, layout: MatroskaLayout, tags: Buffer) {
  if (!layout.tags) {
    return null;
  }
  const space = await spaceOf(file, layout, layout.tags);
  const bytes = fillSpace(IDS.tags, tags, space.end - space.start);
  return bytes && { bytes, position: space.start };
}

/** The writes that make `changes` to the whole-file Tag of the file laid out as `layout`. */
async function planWrites(
  file: WindowedFile,
  layout: MatroskaLayout,
  changes: MatroskaChanges,
): Promise<Write[]> {
  if (layout.firstElements[0]?.id === CRC32_ID) {
    refuse('The file’s Segment is checked by a CRC-32, which any edit would make wrong.');
  }
  const { tags } = layout;
  if (tags?.hasUnknownSize) {
    refuse('The file’s Tags has no size, so where it ends is unknown.');
  }
  const oldData = tags ? await readData(file, tags) : Buffer.alloc(0);
  const needed = changesNeeded(oldData, changes);
  if (Object.keys(needed).length === 0) {
    return [];
  }
  const newData = editedTags(oldData, needed);
  if (!newData) {
    return tags ? writesForRemoval(file, layout, tags) : [];
  }
  const inPlace = await writeInPlace(file, layout, newData);
  return inPlace ? [inPlace] : writesForNewPlace(file, layout, newData);
}

/**
 * Makes `changes` to the SimpleTags of the whole-file Tag of the Matroska file `file`, moving
 * none of its Clusters.
 */
export async function editMatroskaTags(
  file: WindowedFile,
  changes: MatroskaChanges,
): Promise<void> {
  const layout = await readMatroskaLayout(file);
  for (const { position, bytes } of await planWrites(file, layout, changes)) {
    await file.write(position, bytes);
  }
}
