# @prism/photo-engine

A cross-platform Node addon, written in Rust, that turns a photo's bytes into an image Prism can
show. It reads camera RAW files, which neither Chromium nor Sharp can, and renders RAW, JPEG, TIFF
and PNG photos the way Lightroom's white balance, tone, curve, color, mask, crop, straighten and
vignette settings say. Every call runs on libuv's thread pool, so decoding never blocks JavaScript.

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
   whose full size takes 8 s. libjpeg decodes a JPEG straight to a smaller size, down to an eighth,
   where the finished image needs no more.
2. Change its white balance.
3. Change its tone: exposure, highlights, shadows, whites, blacks and contrast.
4. Put it through the tone curves.
5. Change its colors: the color mixer, vibrance and saturation, or black and white instead, and then
   color grading.
6. Apply its masks: sliders for parts of the photo.
7. Crop and straighten it.
8. Shrink it to a longest edge.
9. Add the vignette.
10. Convert it to Display P3, and encode it as WebP or JPEG with that profile.

A photo with edits that will be shown small is shrunk before them, to somewhat more than the finished
image needs. It is left larger the tighter its crop, so the crop never runs out of pixels. A render
at full size, to look at the photo up close, uses every pixel.

Steps 1 to 9 work on 32-bit floating-point numbers in linear light, where twice the light is twice
the number. The colors are those of ProPhoto RGB, which holds nearly everything a camera records, so
that nothing is cut off before the last step. This takes 12 bytes a pixel: about 290 MB for a
24-megapixel photo. A step whose settings are left out or all 0 is skipped.

Tone, colors and masks are applied before cropping, on the whole photo, so a crop never changes how
the rest looks, and masks lie where Lightroom placed them. The vignette comes after, as it follows the frame of the finished photo, and there are
fewer pixels left by then.

On an M3 Mac, decoding a 24-megapixel JPEG and encoding it again at full size takes 0.16 s. White
balance and tone add 0.05 s, curves 0.02 s and all the color settings together 0.06 s. A linear
gradient, a brush of 300 dabs and a luminance range add 0.11 s when each changes exposure, and 0.27 s
with six sliders each, clarity among them. With every step in use, that photo takes 0.65 s at full
size, 0.35 s as a 2560-pixel preview and 0.07 s as a thumbnail.

### Threads

A photo's rows don't depend on each other, so the steps work on several rows at once. All renders
share one group of threads: two fewer than the computer has processor cores, and at most six, so that
the app's window and its file reads always have cores of their own. Images under about 360 × 360
pixels are done on the calling thread, sooner than the others would have woken up. Decoding and
encoding use one thread each.

`PRISM_ENGINE_THREADS` sets the number of threads instead, to compare timings. With `1`, a render
works on one row at a time.

Cube roots, powers and logarithms in the steps that need them for every pixel are close estimates,
right to about one part in a million. The processor works on several of those at once, which it can't
with the standard library's. They change the finished image by at most one level out of 255.

### White balance, tone, curves and colors

The aim is to come close to Lightroom, not to match it exactly. The strengths of the sliders are
estimates, kept as named constants at the top of each step's module, to be tuned against photos
Lightroom exported.

- **White balance** describes the light by its temperature and tint, and adapts the colors from the
  light the photo was made for. For a RAW file, that is the light the camera measured. Parts of a RAW
  photo that are blown out stay white, as they hold no color to correct.
- **Exposure** doubles the light for each stop. The brighter tones bend over smoothly towards white,
  rather than being cut off there, which would shift their hues.
- **Highlights and shadows** change the brightness of whole areas and keep the detail inside them. A
  guided filter, a kind of blur that stops at edges, finds the areas, so edges get no halos.
- **Whites, blacks and contrast** bend the ends and the middle of the tones. No setting makes a dark
  area brighter than a light one.
- **Tone curves** are drawn on the scale stored sRGB values have, as in Lightroom. A curve goes
  smoothly through its points and never swings past them. The curve for all channels keeps hues, and
  the ones for red, green and blue change them.
- **The color mixer, vibrance, saturation and color grading** work in Oklab, a color space made to
  match how people see, so a stronger color doesn't also look brighter. The mixer's eight bands of
  hues overlap, so a setting fades out between them. Vibrance changes pale colors most, and skin
  less. The stronger a color already is, the less it is strengthened, so it keeps its detail.
- **Black and white** goes by how bright each color looks, and the mixer then brightens or darkens
  each band of hues.
- **The vignette** darkens the corners as if less light fell on them, or mixes them with white. It
  is always applied the way of Lightroom's "Highlight Priority" style.

### Masks

A mask group builds an area out of shapes, and applies its own sliders there. Groups are applied in
order, each to what the one before made of the photo. The sliders are the steps for the whole photo
again, and clarity. Two are accepted but do nothing: luminance noise and sharpness.

The rows of the photo are masked one at a time. So a mask adds no copy of the photo to memory, nor a
picture of its area, however many groups, shapes and brush dabs there are.

Adobe documents little of how masks are recorded. These are the assumptions, each explained where it
is used and still to be checked against photos Lightroom exported:

- **A brush's radius** is a fraction of the photo's width, both across and down.
- **A radial gradient's edges** are two corners of the turned box around it, as with a crop below. So
  its `bottom` can be above its `top`.
- **A luminance range** goes by lightness as CIE Lab measures it, of the photo as adjusted so far.
  Lightroom may go by the photo before its edits.
- **A color range's samples** are in CIE Lab, between the least and the most of each number in the
  photo. This is the least certain one.
- **Shapes that overlap** combine like chances, so adding two halves gives three quarters.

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

`src/` holds the Rust, with one module per step, and the entry module with the calls Node sees.
Rendering has two halves. Preparing turns the settings into matrices, tables and places on the photo,
without looking at a pixel, and running applies them. So another way to run the edits, such as on the
graphics card, can start from the same numbers. A step knows nothing of the others: it has a type that
holds what it prepared, with a function that changes a row of the photo. A new step is a new module, a
field where the steps are prepared, and a line where they are run. The algorithms a step is built from, such as a filter, go
in a folder named for the step. What several steps use, such as a curve kept as a table, has a module
of its own beside them. Only one module calls LibRaw. It goes through a small C++ file beside
it, because LibRaw's settings are fields of C++ structs whose layout changes between versions. The
calls to libjpeg have a folder of their own, which turns its errors into Rust's: left alone, libjpeg
ends the process over a damaged file.

`scripts/` holds the build, which first fetches LibRaw's source into `vendor/`. Never edit that
source: the next fetch replaces it. Node loads the addon through the hand-written `index.js` and
`index.d.ts` at the package's root, so update `index.d.ts` when a call changes. The types of masks are
in a file of their own beside it.

The tests make their own small photos, RAW ones included, so no camera files are kept here. What
JavaScript can't see, such as the size a photo is edited at, has tests beside the Rust. Run those with
`cargo test -p prism-photo-engine`; CI doesn't.

## Building

`pnpm turbo build -F @prism/photo-engine` runs Cargo through [napi-rs](https://napi.rs) and writes a
`.node` file beside `index.js`; the tests build it first. LibRaw, libjpeg, zlib and libwebp are
compiled from source into the addon, so nothing needs installing but Rust and the system's C++
compiler. A first build takes a minute or two, and Turborepo reuses it until the Rust, the C++ or a
dependency changes. On macOS it builds for Apple silicon and Intel and joins the two into one addon
with `lipo`. [docs/development.md](../../docs/development.md#native-addons) says how to install Rust.
CI builds and tests the addon on Windows and Linux, not on macOS, so run its tests on a Mac after
changing it.

### LibRaw's source

LibRaw's source isn't in Git. The build downloads a release's source archive from
[LibRaw's GitHub](https://github.com/LibRaw/LibRaw), checks its SHA-256, and unpacks what the addon
needs into `vendor/LibRaw`, which Git ignores. Once LibRaw is compiled, its static library and
headers are kept in `vendor/libraw-prebuilt` (cached across CI runs too), so edits to the Rust code
or the C++ bridge skip downloading and recompiling LibRaw. Plain `cargo` commands need either the
source or the prebuilt cache. If both are missing, build once with
`pnpm -F @prism/photo-engine build`: through `turbo`, a build that is already cached fetches nothing.

`scripts/fetch-libraw.ts` names the release and its SHA-256. To update LibRaw, change both.

## Credits

RAW decoding is by [LibRaw](https://www.libraw.org), Copyright © 2008–2025 LibRaw LLC, which is based
on Dave Coffin's dcraw. LibRaw is offered under the GNU LGPL 2.1 or the CDDL 1.0, and Prism uses it
under the LGPL 2.1. Its license files and copyright notices are in its source archive, and in
`vendor/LibRaw` after a build.

This software is based in part on the work of the Independent JPEG Group.
