import type { Replacement } from '#file-replacements';
import { encodeBox } from '#iso-bmff';
import { encodeNumber } from '#photos/heif/encode-number';
import { FieldReader } from '#photos/heif/field-reader';
import {
  encodeReference,
  encodeXmpItem,
  type ItemReference,
  MAX_SHORT_ID,
} from '#photos/heif/item-list';
import { groupIdsOf, type PhotoItems, replacementOf } from '#photos/heif/photo-items';

// An item for XMP, for a photo that has none.

/**
 * A number no item has yet. It is higher than theirs, as ExifTool found that Apple's Preview
 * ignores an HDR photo's gain map if the items are not in order. The groups of items in a `grpl`
 * box have numbers too, which must not be an item's.
 */
export function newItemId(photo: PhotoItems): number {
  const groupIds = new Set(groupIdsOf(photo));
  const listed = [...photo.items, ...photo.locations].map((item) => item.id);
  const referred = photo.references.flatMap(({ from, to }) => [from, ...to]);
  let id = 1;
  for (const used of [...listed, ...referred]) {
    id = Math.max(id, used + 1);
  }
  while (groupIds.has(id)) {
    id += 1;
  }
  return id;
}

/**
 * That XMP item `id` describes the photo, and also, as ExifTool has it, the HDR image made from the
 * photo and its gain map (`tmap`), which recent iPhones show in its place.
 */
function describingReference({ items, primaryId, references }: PhotoItems, id: number) {
  const toneMapped = items.filter(
    (item) =>
      item.type === 'tmap' &&
      references.some(
        ({ from, to, type }) => type === 'dimg' && from === item.id && to.includes(primaryId),
      ),
  );
  return { from: id, to: [primaryId, ...toneMapped.map((item) => item.id)], type: 'cdsc' };
}

/** The `iinf` box with `content`, and one more item in it, XMP numbered `id`. */
function itemListWith(content: Buffer, id: number): Buffer {
  const reader = new FieldReader(content);
  const versionAndFlags = reader.bytes(4);
  const countBytes = versionAndFlags[0] === 0 ? 2 : 4;
  const newCount = encodeNumber(reader.number(countBytes) + 1, countBytes);
  return encodeBox(
    'iinf',
    Buffer.concat([versionAndFlags, newCount, reader.rest(), encodeXmpItem(id)]),
  );
}

/** The `iref` box with `reference` added to what `old`, its content, holds, if there is one. */
function itemReferencesWith(old: Buffer | null, reference: ItemReference): Buffer {
  const isShort = [reference.from, ...reference.to].every((id) => id <= MAX_SHORT_ID);
  const content = old ?? Buffer.from([isShort ? 0 : 1, 0, 0, 0]);
  return encodeBox('iref', Buffer.concat([content, encodeReference(reference, content[0] ?? 0)]));
}

/** What lists a new XMP item, numbered `id`, that describes the photo. */
export function newItemReplacements(photo: PhotoItems, id: number): Replacement[] {
  const { itemList, itemReferences } = photo;
  const newList = itemListWith(itemList.content, id);
  const newReferences = itemReferencesWith(
    itemReferences?.content ?? null,
    describingReference(photo, id),
  );
  return itemReferences === null
    ? [replacementOf(itemList, Buffer.concat([newList, newReferences]))]
    : [replacementOf(itemList, newList), replacementOf(itemReferences, newReferences)];
}
