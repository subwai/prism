import {
  type Box,
  encodeBox,
  encodeFreeBox,
  freeTypeAt,
  parseBoxes,
  readBoxes,
} from '#quicktime/iso-bmff';
import { encodeXtra, parseXtra, type XtraEntry } from '#quicktime/xtra-box';
import { refuse, TagsError } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { decodePacket, encodePacket, encodePacketWithRoom } from '#xmp-encoding';
import { emptyPacket } from '#xmp-packet';

// The tags of MP4, MOV and M4V files, which are laid out as ISO-BMFF boxes; see `iso-bmff.ts`.
//
// The XMP packet is in one of two places: a top-level `uuid` box with XMP's 16-byte type, as
// Adobe and ExifTool write it, or a `moov/udta/XMP_` box, as Apple writes it. Windows' Xtra box is
// in `moov/udta`. The `moov` box describes the video, and its chunk offsets point at the frames in
// the `mdat` box by their place in the file, so nothing may move `mdat`. Every edit therefore
// either rewrites a box at its own length, or appends a new box at the end of the file and only
// then turns the old one into a `free` box, which every reader skips. A write that stops partway
// leaves the file as it was, or with a box at its end that nothing points at yet.

/** XMP's 16-byte type for a `uuid` box. */
const XMP_UUID = 'BE7ACFCB97A942E89C71999491E3AFAC';
/** The largest `moov` box copied to the end of the file: a long video's runs to a few MB. */
const MAX_MOOV_BYTES = 64 * 1024 * 1024;
/**
 * The room left in a `udta` box written anew, as a `free` box, so the next edits, such as more
 * categories, fit in place rather than copying `moov` again.
 */
const UDTA_ROOM = 1024;
/** The largest XMP packet read. */
const MAX_PACKET_BYTES = 4 * 1024 * 1024;

/** Where a QuickTime file's tags are. */
interface Layout {
  /** The file's top-level boxes. */
  top: Box[];
  moov: Box;
  /** The boxes inside `moov`. */
  moovBoxes: Box[];
  udta: Box | undefined;
  /** The boxes inside `udta`, if it is there. */
  udtaBoxes: Box[];
  /** The box holding the XMP packet, if there is one: a top-level `uuid` box first. */
  xmp: Box | undefined;
  xtra: Box | undefined;
}

/** What a tag edit changes: the XMP packet, and the Xtra box's entries. */
export interface QuickTimeEdit {
  /** The packet as it should be, from the packet as it is, or an empty one if there is none. */
  xmp: (packet: string) => string;
  /** The Xtra box's entries as they should be, from the entries as they are. */
  xtra: (entries: XtraEntry[]) => XtraEntry[];
}

/** The tags a QuickTime file holds: its XMP packet, if any, and its Xtra box's entries. */
export interface QuickTimeTags {
  packet: string | null;
  xtra: XtraEntry[];
}

/** Where `file`'s tags are, reading only the headers of its boxes. */
async function readLayout(file: WindowedFile): Promise<Layout> {
  const top = await readBoxes(file, { end: file.size, start: 0 });
  const moovs = top.filter((box) => box.type === 'moov');
  const [moov] = moovs;
  if (!moov || moovs.length > 1) {
    refuse('The file doesn’t have the one `moov` box a video has.');
  }
  const moovBoxes = await readBoxes(file, { end: moov.end, start: moov.contentStart });
  const udta = moovBoxes.find((box) => box.type === 'udta');
  const udtaBoxes = udta ? await readBoxes(file, { end: udta.end, start: udta.contentStart }) : [];
  const xmp =
    top.find((box) => box.type === 'uuid' && box.userType === XMP_UUID) ??
    udtaBoxes.find((box) => box.type === 'XMP_');
  const xtra = udtaBoxes.find((box) => box.type === 'Xtra');
  return { moov, moovBoxes, top, udta, udtaBoxes, xmp, xtra };
}

/** The content of `box`, refusing one larger than `limit`. */
async function readContent(file: WindowedFile, box: Box, limit: number): Promise<Buffer> {
  const length = box.end - box.contentStart;
  if (length > limit) {
    refuse(`The \`${box.type}\` box is larger than one that holds tags would be.`);
  }
  return Buffer.from(await file.read(box.contentStart, length));
}

/** The XMP packet of the file laid out as `layout`, if it has one it can read. */
async function readPacket(file: WindowedFile, layout: Layout): Promise<string | null> {
  return layout.xmp ? decodePacket(await readContent(file, layout.xmp, MAX_PACKET_BYTES)) : null;
}

/** The entries of the file's Xtra box, if it has one. */
async function readXtra(file: WindowedFile, layout: Layout): Promise<XtraEntry[]> {
  return layout.xtra ? parseXtra(await readContent(file, layout.xtra, MAX_PACKET_BYTES)) : [];
}

/**
 * The tags of the QuickTime file `file`. An Xtra box laid out otherwise than Windows writes it
 * counts as none, so a broken one doesn't hide the XMP.
 */
export async function readQuickTimeTags(file: WindowedFile): Promise<QuickTimeTags> {
  const layout = await readLayout(file);
  const packet = await readPacket(file, layout);
  const xtra = await readXtra(file, layout).catch((error: unknown) => {
    if (error instanceof TagsError) {
      return [];
    }
    throw error;
  });
  return { packet, xtra };
}

/** What a write does to the file: in this order, so a write that stops partway harms nothing. */
interface Writes {
  /** Boxes added at the end of the file, first. */
  appended: Buffer[];
  /** Boxes rewritten at their own length. */
  inPlace: { position: number; bytes: Buffer }[];
  /** Boxes turned into `free` boxes, last, once what replaces them is written. */
  freed: Box[];
}

/** A change to a box inside `udta`: the box it replaces, if any, and the box, or none. */
interface UdtaChange {
  old: Box | undefined;
  box: Buffer | null;
}

/**
 * How to write `change` over the box it replaces at that box's length: the same length, or
 * shorter with a `free` box after it. `null` if it doesn't fit there.
 */
function inPlace(change: UdtaChange): { position: number; bytes: Buffer } | null {
  const { old, box } = change;
  if (!old) {
    return null;
  }
  if (!box) {
    return freeTypeAt(old);
  }
  const room = old.end - old.start;
  if (box.length === room) {
    return { bytes: box, position: old.start };
  }
  if (room - box.length >= 8) {
    return { bytes: Buffer.concat([box, encodeFreeBox(room - box.length)]), position: old.start };
  }
  return null;
}

/** The content of `udta` with `changes` made: replaced boxes swapped, new ones at the end. */
function editedUdta(udtaContent: Buffer, base: number, changes: UdtaChange[]): Buffer {
  const kept = parseBoxes(udtaContent, base).map((box) => {
    const change = changes.find(({ old }) => old?.start === box.start);
    if (change) {
      return change.box ?? Buffer.alloc(0);
    }
    return udtaContent.subarray(box.start - base, box.end - base);
  });
  const added = changes.filter(({ old }) => !old).flatMap(({ box }) => (box ? [box] : []));
  return Buffer.concat([...kept, ...added]);
}

/**
 * A new `moov` box, the old one's content with its `udta` box's `changes` made, or a `udta` box
 * added for them. Everything else in it is copied as it is, so its chunk offsets still point at
 * the frames.
 */
async function editedMoov(file: WindowedFile, layout: Layout, changes: UdtaChange[]) {
  const content = await readContent(file, layout.moov, MAX_MOOV_BYTES);
  const base = layout.moov.contentStart;
  const boxes = parseBoxes(content, base).map((box) => {
    const bytes = content.subarray(box.start - base, box.end - base);
    if (box.type !== 'udta') {
      return bytes;
    }
    const udtaContent = bytes.subarray(box.contentStart - box.start);
    return udtaWithRoom(editedUdta(udtaContent, box.contentStart, changes));
  });
  if (!layout.udta) {
    const udta = editedUdta(Buffer.alloc(0), 0, changes);
    boxes.push(udtaWithRoom(udta));
  }
  return encodeBox('moov', Buffer.concat(boxes));
}

/** A `udta` box holding `content`, then a `free` box for the next edits to fit in. */
function udtaWithRoom(content: Buffer): Buffer {
  return encodeBox('udta', Buffer.concat([content, encodeFreeBox(UDTA_ROOM)]));
}

/** The changes to `udta` that `packet` and `xtra` need, where they differ from what is there. */
function udtaChanges(
  layout: Layout,
  { packet, xtra }: { packet: Buffer | null; xtra: XtraEntry[] | null },
): UdtaChange[] {
  const changes: UdtaChange[] = [];
  if (packet && layout.xmp?.type === 'XMP_') {
    changes.push({ box: encodeBox('XMP_', packet), old: layout.xmp });
  }
  if (xtra) {
    const box = xtra.length > 0 ? encodeBox('Xtra', encodeXtra(xtra)) : null;
    changes.push({ box, old: layout.xtra ?? (box && freeBoxFor(layout, box)) ?? undefined });
  }
  return changes;
}

/**
 * A `free` box in `udta` that `box` fits in, exactly or with room for a `free` box after it, as
 * the one an Xtra box taken out leaves, so putting it back writes nothing outside `udta`.
 */
function freeBoxFor(layout: Layout, box: Buffer): Box | null {
  const fits = (free: Box) => {
    const room = free.end - free.start;
    return room === box.length || room >= box.length + 8;
  };
  return layout.udtaBoxes.find((each) => each.type === 'free' && fits(each)) ?? null;
}

/**
 * The packet bytes for the XMP box as edited: at the old packet's length if it fits, or with
 * room to spare for the next edit.
 */
function packetBytes(layout: Layout, packet: string): Buffer {
  const old = layout.xmp;
  return (old && encodePacket(packet, old.end - old.contentStart)) ?? encodePacketWithRoom(packet);
}

/** The writes that put `edit` into `file`. */
async function planWrites(
  file: WindowedFile,
  layout: Layout,
  edit: QuickTimeEdit,
): Promise<Writes> {
  const writes: Writes = { appended: [], freed: [], inPlace: [] };
  const oldPacket = await readPacket(file, layout);
  if (layout.xmp && oldPacket === null) {
    refuse('The file’s XMP isn’t a packet that can be read.');
  }
  const startPacket = oldPacket ?? emptyPacket();
  const newPacket = edit.xmp(startPacket);
  const packet = newPacket === startPacket ? null : packetBytes(layout, newPacket);
  const oldXtra = await readXtra(file, layout);
  const newXtra = edit.xtra(oldXtra);
  const xtra = encodeXtra(newXtra).equals(encodeXtra(oldXtra)) ? null : newXtra;

  if (packet && layout.xmp?.type !== 'XMP_') {
    planUuid(writes, layout.xmp, packet);
  }
  const changes = udtaChanges(layout, { packet, xtra });
  const fitted = changes.map((change) => inPlace(change));
  if (fitted.every((write) => write !== null)) {
    writes.inPlace.push(...fitted);
  } else {
    writes.appended.push(await editedMoov(file, layout, changes));
    writes.freed.push(layout.moov);
  }
  return writes;
}

/** Plans writing `packet` into the top-level `uuid` box `old`, or a new one if it is absent. */
function planUuid(writes: Writes, old: Box | undefined, packet: Buffer) {
  if (old && packet.length === old.end - old.contentStart) {
    writes.inPlace.push({ bytes: packet, position: old.contentStart });
    return;
  }
  writes.appended.push(encodeBox('uuid', packet, XMP_UUID));
  if (old) {
    writes.freed.push(old);
  }
}

/** Makes `writes`: appended boxes first, then boxes rewritten in place, then old boxes freed. */
async function makeWrites(file: WindowedFile, layout: Layout, writes: Writes) {
  if (writes.appended.length > 0) {
    if (layout.top.at(-1)?.runsToEnd) {
      refuse('The file’s last box runs to its end, so nothing can be added after it.');
    }
    await file.write(file.size, Buffer.concat(writes.appended));
  }
  for (const { position, bytes } of writes.inPlace) {
    await file.write(position, bytes);
  }
  for (const box of writes.freed) {
    const { position, bytes } = freeTypeAt(box);
    await file.write(position, bytes);
  }
}

/** Makes `edit` to the tags of the QuickTime file `file`, moving none of its frames. */
export async function editQuickTimeTags(file: WindowedFile, edit: QuickTimeEdit): Promise<void> {
  const layout = await readLayout(file);
  await makeWrites(file, layout, await planWrites(file, layout, edit));
}
