import { encodeElement, encodeId, encodeUnsigned, parseElements } from '#matroska/ebml';
import { FRAMES } from '../../__tests__/files.ts';

// Matroska files built byte by byte for tests, around frames no write may change.

export const ID = {
  cluster: 0x1f_43_b6_75,
  crc32: 0xbf,
  ebml: 0x1a_45_df_a3,
  info: 0x15_49_a9_66,
  seek: 0x4d_bb,
  seekHead: 0x11_4d_9b_74,
  segment: 0x18_53_80_67,
  simpleTag: 0x67_c8,
  tag: 0x73_73,
  tagName: 0x45_a3,
  tagString: 0x44_87,
  tags: 0x12_54_c3_67,
  targetTypeValue: 0x68_ca,
  targets: 0x63_c0,
};

export const CLUSTER = encodeElement(ID.cluster, FRAMES);
export const INFO = encodeElement(ID.info, Buffer.alloc(10));

/**
 * A Tags element with one Tag of `targetType` holding `values`: given as pairs, a name can be
 * repeated.
 */
export function tagsOf(
  values: Record<string, string> | [string, string][],
  targetType = 50,
): Buffer {
  const entries = Array.isArray(values) ? values : Object.entries(values);
  const simpleTags = entries.map(([name, value]) => {
    const nameElement = encodeElement(ID.tagName, Buffer.from(name));
    const valueElement = encodeElement(ID.tagString, Buffer.from(value));
    return encodeElement(ID.simpleTag, Buffer.concat([nameElement, valueElement]));
  });
  const targets = encodeElement(
    ID.targets,
    encodeElement(ID.targetTypeValue, encodeUnsigned(targetType)),
  );
  return encodeElement(ID.tags, encodeElement(ID.tag, Buffer.concat([targets, ...simpleTags])));
}

/** A SeekHead pointing at `positions`, by ID, from the Segment's data. */
function seekHeadOf(positions: [number, number][]): Buffer {
  const seeks = positions.map(([id, position]) => {
    const idElement = encodeElement(0x53_ab, encodeId(id));
    const positionElement = encodeElement(0x53_ac, encodeUnsigned(position));
    return encodeElement(ID.seek, Buffer.concat([idElement, positionElement]));
  });
  return encodeElement(ID.seekHead, Buffer.concat(seeks));
}

/**
 * A Matroska file of `children`, after a SeekHead pointing at the ones with the IDs in `seek` if
 * given. The Segment's size is given, or unknown.
 */
export function matroskaFile({
  children,
  seek,
  hasUnknownSize = false,
}: {
  children: Buffer[];
  seek?: number[];
  hasUnknownSize?: boolean;
}): Buffer {
  let seekHead: Buffer = Buffer.alloc(0);
  if (seek) {
    // The SeekHead's length moves what it points at, so it is worked out twice.
    for (let pass = 0; pass < 2; pass += 1) {
      let position = seekHead.length;
      const positions: [number, number][] = [];
      for (const child of children) {
        const [element] = parseElements(child);
        if (element && seek.includes(element.id)) {
          positions.push([element.id, position]);
        }
        position += child.length;
      }
      seekHead = seekHeadOf(positions);
    }
  }
  const data = Buffer.concat([seekHead, ...children]);
  const header = encodeElement(ID.ebml, encodeElement(0x42_82, Buffer.from('webm')));
  const segment = hasUnknownSize
    ? Buffer.concat([
        encodeId(ID.segment),
        Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
        data,
      ])
    : encodeElement(ID.segment, data, 8);
  return Buffer.concat([header, segment]);
}

/** Whether `after` still holds the frames where `before` did. */
export function keepsFrames(before: Buffer, after: Buffer) {
  const at = before.indexOf(FRAMES);
  return at !== -1 && after.subarray(at, at + FRAMES.length).equals(FRAMES);
}
