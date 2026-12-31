# @prism/xmp-adjustments

Parses Adobe Camera Raw (`crs:*`) develop settings from standalone `.xmp` sidecars and embedded XMP
packets into a normalized `PhotoAdjustments` object and a deterministic `adjustmentsHash`. It also
reads the rating and keywords beside them, and changes the rating in a sidecar's text.

## What it is for

Lightroom stores non-destructive edits in RDF/XML under the Camera Raw Settings namespace
(`http://ns.adobe.com/camera-raw-settings/1.0/`). Different tools bind different prefixes to that
namespace and write properties either as attributes on `rdf:Description` or as nested elements and
`rdf:Seq` lists. This package turns either form into one compact, versioned structure with neutral
defaults stripped out, so Prism knows whether a photo has active visual adjustments, flags
unsupported Lightroom features, and produces a stable hash for thumbnail and preview caches.

Exported JPEGs and TIFFs carry `crs:AlreadyApplied="True"` because Lightroom already baked their
edits into the pixels. Unless the caller specifies that the XMP came from a sidecar override, this
package treats those adjustments as inactive (`adjustmentsHash: null`) so Prism never applies edits
twice.

## Layout

- `src/` holds the package entry point (`index.ts`), the `PhotoAdjustments` and mask types,
  canonicalization, and deterministic hashing.
- `src/xml/` holds the single-pass, namespace-aware XML/RDF parser and property readers.
- `src/parse/` holds the Adobe Camera Raw (`crs:*`) normalizers and unsupported-feature detection.
  `src/parse/masks/` turns Lightroom's mask groups into shapes and local sliders.
- `src/edit/` holds the changes Prism makes to a sidecar's text, by the positions `src/xml/` notes
  as it parses.
- `src/__tests__/` holds the unit tests.

Everything outside the package imports from `src/index.ts`. `src/xml/` knows nothing about Camera
Raw semantics; `src/parse/` builds on `src/xml/` and `src/hash.ts`, and `src/edit/` on `src/xml/` and
`src/parse/`.

## Rules

- **Pure TypeScript, zero runtime dependencies.** Only Node's `node:crypto` (for SHA-256) is used;
  nothing touches the filesystem, Electron, or React.
- **Keep neutral defaults out of the output.** Omitting zeroed sliders, identity curves, and
  as-shot white balance keeps serialized catalog rows small and ensures unedited photos keep a
  `null` `adjustmentsHash`.
- **A mask never covers more than it did in Lightroom.** Where a shape can't be drawn, such as an AI
  mask, leave it out if the area only gets smaller, and drop the whole mask group if it would grow.
- **The hash is of the edits alone.** The rating and keywords change no pixel, so they stay out of
  `adjustmentsHash`, or rating a photo would make its thumbnails again.
- **An edit changes only what it is for.** Never write a sidecar out again from what was parsed:
  splice the new text into the old bytes, read the result back, and throw rather than guess. Prism
  writes no `crs:*` settings.
- **Separate metadata from rendering.** This package never touches pixels; pixel math belongs in
  `@prism/photo-engine`.
