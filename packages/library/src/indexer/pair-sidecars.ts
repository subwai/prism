import type { ListedSidecar } from '#disk/sidecar-file';
import type { SidecarMetadata } from '@prism/catalog';
import type { PhotoEntry } from '@prism/shared';

// Camera RAW extensions paired with `.xmp` sidecars ahead of sibling JPEGs/PNGs/TIFFs.
// Listed here so sidecar pairing already prioritizes RAW files before RAW formats are wired into
// `@prism/media`'s viewer formats.
const RAW_EXTENSIONS = new Set([
  '.arw',
  '.cr2',
  '.cr3',
  '.dng',
  '.nef',
  '.nrw',
  '.orf',
  '.pef',
  '.raf',
  '.raw',
  '.rw2',
  '.srw',
]);

const SIDECAR_EXTENSION = '.xmp';

/** A folder entry considered for `.xmp` sidecar pairing. */
export interface PairableEntry {
  id: string;
  name: string;
  kind: PhotoEntry['kind'];
}

/** Whether `name` is a companion `.xmp` sidecar filename (case-insensitive). */
export function isSidecarName(name: string): boolean {
  return name.toLowerCase().endsWith(SIDECAR_EXTENSION);
}

/**
 * The lowercase target name of a `.xmp` sidecar with its `.xmp` suffix stripped:
 * `'IMG_0001.CR3.xmp'` -> `'img_0001.cr3'`, `'IMG_0001.XMP'` -> `'img_0001'`.
 */
export function sidecarTargetOf(name: string): string {
  return name.slice(0, -SIDECAR_EXTENSION.length).toLowerCase();
}

/** Filename without its last extension: `'IMG_0001.CR3'` -> `'IMG_0001'`, `'a.b.jpg'` -> `'a.b'`. */
export function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Whether `name` carries a camera RAW extension. */
function isRawPhotoName(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && RAW_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/** Whether `entry` is a photo (non-RAW image or camera RAW file) that can pair with a `.xmp` sidecar. */
export function isPairablePhoto(entry: Pick<PhotoEntry, 'kind' | 'name'>): boolean {
  return entry.kind === 'image' || (entry.kind !== 'directory' && isRawPhotoName(entry.name));
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function comparePhotoPriority(left: PairableEntry, right: PairableEntry): number {
  const rawDelta = Number(isRawPhotoName(right.name)) - Number(isRawPhotoName(left.name));
  if (rawDelta !== 0) {
    return rawDelta;
  }
  return (
    compareText(left.name.toLowerCase(), right.name.toLowerCase()) ||
    compareText(left.name, right.name)
  );
}

/** Picks a matching sidecar for `lowercaseTarget`, preferring exact case when a FS holds both. */
function pickSidecar(
  candidates: readonly ListedSidecar[] | undefined,
  exactTarget: string,
  used: ReadonlySet<ListedSidecar>,
): ListedSidecar | undefined {
  if (!candidates) {
    return undefined;
  }
  const available = candidates.filter((sidecar) => !used.has(sidecar));
  if (available.length === 0) {
    return undefined;
  }
  return (
    available.find((sidecar) => sidecar.name.slice(0, -SIDECAR_EXTENSION.length) === exactTarget) ??
    available[0]
  );
}

/** `sidecar` as the catalog keeps it for the photo `photoId`. */
export function sidecarMetadataOf(photoId: string, sidecar: ListedSidecar): SidecarMetadata {
  return {
    id: photoId,
    sidecarInode: sidecar.inode,
    sidecarModifiedMs: sidecar.modifiedMs,
    sidecarName: sidecar.name,
    sidecarSize: sidecar.size,
  };
}

/**
 * Pairs `.xmp` sidecars with photos from the same folder in memory (zero disk calls).
 * - Exact `<filename>.xmp` (e.g. `IMG_0001.CR3.xmp`) takes precedence over `<stem>.xmp`.
 * - Matching is case-insensitive on filename and stem, preserving the sidecar's spelling on disk.
 * - When a RAW and a non-RAW photo share one `<stem>.xmp`, the sidecar attaches to the RAW.
 * - Orphan `.xmp` files with no matching photo are ignored quietly.
 */
export function pairSidecars(
  entries: readonly PairableEntry[],
  sidecars: readonly ListedSidecar[],
): SidecarMetadata[] {
  const photos = entries.filter((entry) => isPairablePhoto(entry)).toSorted(comparePhotoPriority);
  if (photos.length === 0 || sidecars.length === 0) {
    return [];
  }

  const sidecarsByTarget = new Map<string, ListedSidecar[]>();
  const sortedSidecars = sidecars.toSorted((left, right) => compareText(left.name, right.name));
  for (const sidecar of sortedSidecars) {
    const target = sidecarTargetOf(sidecar.name);
    if (target.length === 0) {
      continue;
    }
    const list = sidecarsByTarget.get(target);
    if (list) {
      list.push(sidecar);
    } else {
      sidecarsByTarget.set(target, [sidecar]);
    }
  }

  const paired = new Map<string, SidecarMetadata>();
  const used = new Set<ListedSidecar>();

  // Pass 1: exact `<filename>.xmp` matches take precedence over `<stem>.xmp`.
  for (const photo of photos) {
    const exact = pickSidecar(sidecarsByTarget.get(photo.name.toLowerCase()), photo.name, used);
    if (exact) {
      paired.set(photo.id, sidecarMetadataOf(photo.id, exact));
      used.add(exact);
    }
  }

  // Pass 2: `<stem>.xmp` attaches to the stem's preferred owner (RAW ahead of non-RAW).
  // If that owner already took an exact `<filename>.xmp`, the stem sidecar is left unused rather
  // than reassigned to a sibling JPEG.
  const stemOwner = new Map<string, PairableEntry>();
  for (const photo of photos) {
    const stem = stemOf(photo.name).toLowerCase();
    if (!stemOwner.has(stem)) {
      stemOwner.set(stem, photo);
    }
  }
  for (const [stem, owner] of stemOwner) {
    if (paired.has(owner.id)) {
      continue;
    }
    const matched = pickSidecar(sidecarsByTarget.get(stem), stemOf(owner.name), used);
    if (matched) {
      paired.set(owner.id, sidecarMetadataOf(owner.id, matched));
      used.add(matched);
    }
  }

  return [...paired.values()];
}

/** Whether a newly paired sidecar differs from what the catalog recorded before. */
function sidecarHasChanged(known: SidecarMetadata | undefined, next: SidecarMetadata): boolean {
  return (
    known?.sidecarName !== next.sidecarName ||
    known.sidecarSize !== next.sidecarSize ||
    known.sidecarModifiedMs !== next.sidecarModifiedMs ||
    known.sidecarInode !== next.sidecarInode
  );
}

/** Computes the minimal sidecar upserts and clears for one folder sync. */
export function diffSidecars(
  known: readonly SidecarMetadata[],
  paired: readonly SidecarMetadata[],
  removedEntryIds: ReadonlySet<string>,
): { upserts: SidecarMetadata[]; cleared: string[] } {
  const knownById = new Map(known.map((sidecar) => [sidecar.id, sidecar]));
  const pairedById = new Map(paired.map((sidecar) => [sidecar.id, sidecar]));
  const upserts = paired.filter((next) => sidecarHasChanged(knownById.get(next.id), next));
  const cleared = known
    .filter((prev) => !removedEntryIds.has(prev.id) && !pairedById.has(prev.id))
    .map((prev) => prev.id);
  return { cleared, upserts };
}
