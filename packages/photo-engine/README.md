# @prism/photo-engine

A cross-platform Node addon, written in Rust, that turns a photo's bytes into an image Prism can
show. It reads camera RAW files, which neither Chromium nor Sharp can, and renders RAW, JPEG, TIFF
and PNG photos the way Lightroom's crop and straighten settings say. Every call runs on libuv's
thread pool, so decoding never blocks JavaScript.

It takes bytes rather than paths. The caller reads the file whole, once, so LibRaw's many small
reads never each become a round trip to a network share.

## What it covers

**The camera's own preview.** Nearly every RAW file has a finished JPEG inside. Extracting it takes
a few milliseconds, against hundreds to develop the sensor's data, so it is the quickest way to show
an unedited RAW photo.

**Rendering a photo**, in this order:

1. Decode it, and turn it upright by its EXIF orientation. LibRaw develops RAW files, at half their
   width and height when asked. That takes about a third of the time: 0.3 s rather than 0.9 s for a
   24-megapixel photo on an Apple silicon Mac, and far less than that for Fujifilm's X-Trans sensors,
   whose full size takes 8 s.
2. Crop and straighten it.
3. Shrink it to a longest edge.
4. Encode it as WebP or JPEG.

Everything from step 1 on is Display P3 with 16 bits a channel, and the result carries the
Display P3 profile.

### Crop and straighten

Lightroom turns the crop's frame, not the photo, and records two of the frame's corners. So with an
angle, the frame's width isn't `right - left`: `src/crop.rs` has a drawing and the arithmetic. The
corners are fractions of the upright photo, after its EXIF orientation.

### How RAW photos look

A RAW file is developed with the camera's white balance and nothing else. It comes out darker and
flatter than the camera's preview, which has the maker's brightness and contrast applied. LibRaw can
brighten each photo by its own histogram, but that is turned off: it would give every photo a
different starting point for its exposure setting.

### What it can't read

- DNGs compressed with JPEG XL, which newer iPhones and Lightroom can write. LibRaw needs Adobe's DNG
  SDK for them. Their embedded preview can still be extracted.
- TIFFs compressed with JPEG, and those with a color palette. Sharp reads both.

## Layout

`src/` holds the Rust, with one module per step, and the entry module with the calls Node sees. Each
step takes and gives a whole image and knows nothing of the others, so a new step is a new module and
a line in the module that lists the steps. Only one module calls LibRaw. It goes through a small C++
file beside it, because LibRaw's settings are fields of C++ structs whose layout changes between
versions.

`vendor/` holds LibRaw's source, never edited here. Node loads the addon through the hand-written
`index.js` and `index.d.ts` at the package's root, so update `index.d.ts` when a call changes.

The tests make their own small photos, RAW ones included, so no camera files are kept here.

## Building

`pnpm turbo build -F @prism/photo-engine` runs Cargo through [napi-rs](https://napi.rs) and writes a
`.node` file beside `index.js`; the tests build it first. LibRaw, libjpeg, zlib and libwebp are
compiled from source into the addon, so nothing needs installing but Rust and the system's C++
compiler. A first build takes a minute or two, and Turborepo reuses it until the Rust, the C++ or a
dependency changes. On macOS it builds for Apple silicon and Intel and joins the two into one addon
with `lipo`. [docs/development.md](../../docs/development.md#native-addons) says how to install Rust.
CI builds and tests the addon on Windows and Linux, not on macOS, so run its tests on a Mac after
changing it.

### Updating LibRaw

`vendor/LibRaw` is release 0.22.3 of [LibRaw](https://github.com/LibRaw/LibRaw), from the source
archive of its GitHub tag (SHA-256
`7edf96c5b70cff88980a02ab0fc8af125cb6a4a377985573c654439d9d02355c`). It keeps the `.cpp` and `.h`
files of `src/`, `internal/` and `libraw/`, and the license files. The `*_ph.cpp` files are left out,
as they are empty stand-ins for the files they are named after. To update it, replace the folder with
the same files of the new release, and change the version and checksum here.

## Credits

RAW decoding is by [LibRaw](https://www.libraw.org), Copyright © 2008–2025 LibRaw LLC, which is based
on Dave Coffin's dcraw. LibRaw is offered under the GNU LGPL 2.1 or the CDDL 1.0, and Prism uses it
under the LGPL 2.1. Its license files and copyright notices are in `vendor/LibRaw`.

This software is based in part on the work of the Independent JPEG Group.
