import { movedPositionOf, type Replacement } from '#file-replacements';
import { type Box, encodeBox, encodeBoxHeader, readBoxes } from '#iso-bmff';
import {
  type ByteRun,
  lengthOf,
  replacementsOfContent,
  runsOfItem,
} from '#photos/heif/item-content';
import { encodeItemLocations, type ItemLocation } from '#photos/heif/item-locations';
import {
  refuseMisplacedItems,
  refuseSharedBytes,
  refuseUnknownBoxes,
} from '#photos/heif/layout-checks';
import { newItemId, newItemReplacements } from '#photos/heif/new-xmp-item';
import { findXmpItem, type PhotoItems, replacementOf } from '#photos/heif/photo-items';
import type { WindowedFile } from '#windowed-file';
import { encodeReadOnlyPacket } from '#xmp-encoding';

// New XMP goes in an `mdat` box of its own right after `meta`, so everything after it moves, and
// `meta` has to say where to. That could be avoided by putting it at the end of the file, but
// phones find a motion photo's video by counting back from there, and `meta` nearly always has to
// grow anyway. It is safe because the places are worked out from the very list of replacements that
// the new file is made from: each run of bytes an item has is either copied whole, and is found
// where that list puts it, or cut into, and the photo is refused. It also puts the XMP beside
// `meta`, where one read finds both.

/**
 * The `mdat` box right after `meta`, if it holds the old XMP, in `runs`, and nothing else, as this
 * package writes it. The new one takes its place, so a photo doesn't grow with each change.
 */
function findOwnXmpBox(fileBoxes: Box[], meta: Box, runs: ByteRun[]): Box | null {
  const next = fileBoxes.find(({ start }) => start === meta.end);
  const [run, second] = runs;
  const isOwn =
    next?.type === 'mdat' &&
    !second &&
    run?.position === next.contentStart &&
    run.position + run.length === next.end;
  return isOwn ? next : null;
}

/** `changes`, which are in and after the `meta` box, with what gives that box its new length. */
function withMetaLength(meta: Box, changes: Replacement[]): Replacement[] {
  let length = meta.end - meta.contentStart;
  for (const change of changes) {
    if (change.position < meta.end) {
      length += change.bytes.length - change.length;
    }
  }
  const header = {
    bytes: encodeBoxHeader('meta', length),
    length: meta.contentStart - meta.start,
    position: meta.start,
  };
  return [header, ...changes];
}

/** Where the item at `location` is once `replacements` are made. */
function movedLocation(location: ItemLocation, replacements: Replacement[]): ItemLocation {
  // What is in the `idat` box is counted from the start of it, wherever it goes.
  if (location.holder === 'idat') {
    return location;
  }
  const extents = location.extents.map(({ length, offset }) => ({
    length,
    offset: movedPositionOf({ length, position: offset }, replacements),
  }));
  return { ...location, extents };
}

/** `locations` with `xmp` in the place of the old one of the same item, or last if it is new. */
function locationsWith(locations: ItemLocation[], xmp: ItemLocation): ItemLocation[] {
  return locations.some(({ id }) => id === xmp.id)
    ? locations.map((location) => (location.id === xmp.id ? xmp : location))
    : [...locations, xmp];
}

/** What gives the photo the XMP `packet`, in the place of any it has. */
export async function xmpReplacements(
  file: WindowedFile,
  photo: PhotoItems,
  packet: string,
): Promise<Replacement[]> {
  const { itemLocations, locations, locationsVersion: version, meta } = photo;
  const fileBoxes = await readBoxes(file, { end: file.size, start: 0 });
  refuseUnknownBoxes(fileBoxes, photo);
  refuseMisplacedItems(file.size, photo);

  const old = findXmpItem(photo);
  const oldRuns = old ? runsOfItem(photo, old) : [];
  if (old) {
    refuseSharedBytes(photo, old, oldRuns);
  }
  const id = old?.id ?? newItemId(photo);
  const content = encodeReadOnlyPacket(packet);
  const oldBox = findOwnXmpBox(fileBoxes, meta, oldRuns);
  const oldBoxEnd = oldBox?.end ?? meta.end;
  const changes: Replacement[] = [
    ...(old ? [] : newItemReplacements(photo, id)),
    // Old XMP among other content is zeroed, so no program that searches the file for it finds it.
    ...(oldBox ? [] : replacementsOfContent(oldRuns, Buffer.alloc(lengthOf(oldRuns)))),
    { bytes: encodeBox('mdat', content), length: oldBoxEnd - meta.end, position: meta.end },
  ];
  const changesFor = (newLocations: ItemLocation[]) => {
    const box = encodeItemLocations({ locations: newLocations, version });
    return withMetaLength(meta, [replacementOf(itemLocations, box), ...changes]);
  };
  const xmpAt = (offset: number): ItemLocation => ({
    extents: [{ length: content.length, offset }],
    holder: 'file',
    id,
  });

  // Where everything goes depends on how long everything is, but not the other way round. So the
  // changes are first worked out with the old places, only to learn how far they move what is there.
  const draft = changesFor(locationsWith(locations, xmpAt(0)));
  const others = locations.filter((location) => location.id !== id);
  const moved = new Map(others.map((location) => [location.id, movedLocation(location, draft)]));
  const newContentEnd = movedPositionOf({ length: 0, position: oldBoxEnd }, draft);
  const newLocations = locationsWith(locations, xmpAt(newContentEnd - content.length));
  return changesFor(newLocations.map((location) => moved.get(location.id) ?? location));
}
