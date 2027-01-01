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

1. Decode it. LibRaw reads a RAW file's sensor data, which the engine then turns into colors, at half
   the width and height when asked; see [How RAW photos are developed](#how-raw-photos-are-developed).
   libjpeg decodes a JPEG straight to a smaller size, down to an eighth, where the finished image needs
   no more.
2. Go back from the finished photo a JPEG, TIFF or PNG holds to the light of the scene, if step 3 or 4
   changes it. A RAW file holds that light already.
3. Change its white balance.
4. Change its tone: exposure, highlights, shadows, whites, blacks and contrast. This ends with the
   curve that makes a finished photo of the scene's light.
5. Put it through the tone curves.
6. Change its colors: the color mixer, vibrance and saturation, or black and white instead.
7. Apply its masks: sliders for parts of the photo.
8. Crop and straighten it.
9. Shrink it to a longest edge.
10. Add the vignette, and then color grading.
11. Convert it to Display P3, turn it upright by its EXIF orientation, and encode it as WebP or JPEG
    with that profile.

A photo with edits that will be shown small is shrunk before them, to somewhat more than the finished
image needs. It is left larger the tighter its crop, so the crop never runs out of pixels. A render
at full size, to look at the photo up close, uses every pixel.

Steps 1 to 10 work on 32-bit floating-point numbers in linear light, where twice the light is twice
the number. The colors are those of ProPhoto RGB, which holds nearly everything a camera records, so
that nothing is cut off before the last step. This takes 12 bytes a pixel: about 290 MB for a
24-megapixel photo on the processor. A step whose settings are left out or all 0 is skipped.

Tone, colors and masks are applied before cropping, on the whole photo, so a crop never changes how
the rest looks, and masks lie where Lightroom placed them. The vignette comes after, as it follows the
frame of the finished photo, and there are fewer pixels left by then. Color grading tints each tone by
how bright the vignette left it, as in Lightroom.

The photo is turned upright last, because Lightroom measures crops and masks on the photo as it is
stored.

On an M3 Mac, decoding a 24-megapixel JPEG and encoding it again at full size takes 0.16 s. White
balance and tone add 0.06 s, curves 0.02 s and all the color settings together 0.09 s. A linear
gradient, a brush of 300 dabs and a luminance range add 0.17 s when each changes exposure, and 0.40 s
with six sliders each, clarity among them. With every step in use, that photo takes 0.77 s at full
size, 0.33 s as a 2560-pixel preview and 0.07 s as a thumbnail.

### Threads

A photo's rows don't depend on each other, so the steps work on several rows at once. All renders
share one group of threads: two fewer than the computer has processor cores, and at most six, so that
the app's window and its file reads always have cores of their own. Images under about 360 × 360
pixels are done on the calling thread, sooner than the others would have woken up. Decoding and
encoding use one thread each, but for Canon's CR3 files: those hold the pixels behind each of the four
filters apart, so four threads read them, in 50 ms rather than 190 for 24 megapixels.

`PRISM_ENGINE_THREADS` sets the number of threads instead, to compare timings. With `1`, a render
works on one row at a time.

Cube roots, powers and logarithms in the steps that need them for every pixel are close estimates,
right to about one part in a million. The processor works on several of those at once, which it can't
with the standard library's. They change the finished image by at most one level out of 255.

### The graphics card

A graphics card can work on a photo's pixels much faster than the processor. It has a program for
every step but decoding and encoding. It is reached through [wgpu](https://wgpu.rs), so one set of
programs, written in WGSL, does for Metal on macOS, Direct3D 12 on Windows and Vulkan on Linux.

On an M3 Mac, a 24-megapixel JPEG with every edit but masks takes 0.16 s at full size, rather than the
processor's 0.40 s, and 0.19 s rather than 0.24 s as a 2560-pixel preview. Nearly all the rest of that
time goes to decoding and encoding, which the processor does either way. With three masks of six sliders
each as well, a brush of 500 dabs among them, it takes 0.23 s at full size rather than 0.81 s, 0.20 s
rather than 0.39 s as a preview, and 0.04 s rather than 0.07 s as a thumbnail. The first render takes up
to 0.4 s longer, as it compiles the programs. Those for masks are compiled by the first photo that has one.

- **The photo goes to the card once, and the finished image comes back once.** A JPEG or PNG goes as
  the 3 bytes a pixel it is stored with, a RAW photo as the 2 its sensor recorded, and the image comes
  back with 3. Nothing in between is copied back.
- **Both ways give the same colors.** The programs take every table, matrix and constant from the steps
  for the processor, so tuning a slider changes both. Tests compare the two for each edit.
- **Memory is the slow part.** Making room for a whole photo at full precision, 384 MB for 24
  megapixels, takes longer than any edit. So where a photo is neither straightened nor shrunk and has no
  masks, one program does everything, from the stored bytes to the finished ones. That one works out a RAW
  photo's colors a pixel at a time, as it edits them. Masks change the photo
  in place, one after the other, so more of them take no more room.
- **A brush is cut into tiles.** The processor lists the dabs that reach each square of 16 × 16 pixels, in
  the order they were painted, and a pixel goes only through its own tile's. So the time a brush takes
  depends on how much its dabs overlap: 5,000 of them on 24 megapixels take about 1 ms if they are 120
  pixels wide, 9 ms at 240 and 58 ms at 600, where the processor takes 20, 60 and 330 ms.
- **The processor keeps what it does as fast.** That is a photo edited at under a megapixel, as most
  thumbnails are, one without edits, and one that LibRaw developed with no more than white balance and
  tone: its pixels are floating-point numbers, which take longer to load. Masks are slower work, so a
  photo with any goes to the card from a quarter of a megapixel on, thumbnails included.
- **Every other RAW photo goes to the card**, edited or not, as working out its colors is work, too.

The card is only ever a help, so a computer without one renders everything all the same:

- **Nothing looks for a card until it is asked for.** The first call that needs it starts it, for the
  whole process, and has it do a small calculation, as some drivers start but don't work. A render
  with `acceleration: 'cpu'` never starts it.
- **A card imitated in software doesn't count.** The engine's own code for the processor is faster.
- **One failure ends its use.** After an error, a lost card or one that takes over 10 s to answer, the
  process doesn't try again until it restarts, so a broken driver can't slow down every photo.
- **Two renders use it at once.** Each keeps whole photos in the card's memory, and others wait.
- **A photo must fit in one buffer**, of at most 1 GiB or what the card allows, which is 67 megapixels
  at 16 bytes a pixel. A larger one, such as a wide panorama, is for the processor.
- **The lists of a photo's brushes can take 128 MB.** Thousands of dabs as large as the photo take more, and
  are for the processor.

With `acceleration: 'gpu'`, a render fails where no card works, for tests and measurements.
`gpuStatus()` names the card, or says why there is none.

### White balance, tone, curves and colors

The aim is to come close to Lightroom, not to match it exactly. The strengths of the sliders are kept
as named constants at the top of each step's module, tuned against photos Lightroom exported.
`@prism/photo-calibration` measures how close they come.

- **The scene's light and the finished photo.** A sensor records light that looks dark and flat on a
  screen, and one curve makes a finished photo of it. White balance, exposure, highlights, shadows,
  clarity and the vignette are about the light before that curve. For a photo that has such a curve
  already, such as a JPEG, Lightroom takes it off first and puts it back after. So an exposure of -1
  darkens a JPEG's middle tones by more than a stop, and its highlights by less.
- **White balance** describes the light by its temperature and tint, and adapts the colors from the
  light the photo was made for. For a RAW file, that is the light the camera measured. Parts of a RAW
  photo that are blown out stay white, as they hold no color to correct. The photo also gets brighter or
  darker, so that the brightest white card the sensor can record in the new light is white.
- **Exposure** doubles the scene's light for each stop. The brighter tones bend over smoothly towards
  white, rather than being cut off there, which would shift their hues.
- **Highlights and shadows** change the brightness of whole areas and keep the detail inside them. A
  guided filter, a kind of blur that stops at edges, finds the areas, so edges get no halos.
- **Whites, blacks and contrast** bend the ends and the middle of the tones. No setting makes a dark
  area brighter than a light one.
- **Tone curves** are drawn on the scale stored sRGB values have, as in Lightroom. A curve goes
  smoothly through its points and never swings past them. The curve for all channels keeps hues, and
  the ones for red, green and blue change them. Each of the four sliders moves its own part of the tones
  most, and fades out over the parts beside it.
- **The color mixer, vibrance, saturation and color grading** work in Oklab, a color space made to
  match how people see, so a stronger color doesn't also look brighter. The mixer's eight bands of
  hues overlap, so a setting fades out between them. Vibrance changes pale colors most, and skin
  less. The stronger a color already is, the less it is strengthened, so it keeps its detail.
- **Black and white** goes by how bright each color looks, and the mixer then brightens or darkens
  each band of hues.
- **The vignette** darkens the corners as if less light had fallen on the scene there, or mixes them with
  white. It is always applied the way of Lightroom's "Highlight Priority" style.

### Masks

A mask group builds an area out of shapes, and applies its own sliders there. Groups are applied in
order, each to what the one before made of the photo. The sliders are the steps for the whole photo
again, and clarity. Two are accepted but do nothing: luminance noise and sharpness.

The processor masks the rows of the photo one at a time, and the graphics card each pixel by itself. So a
mask adds no copy of the photo to memory, nor a picture of its area, however many groups, shapes and brush
dabs there are.

Adobe documents little of how masks are recorded. These are the assumptions, each explained where it
is used:

- **Places** are fractions of the photo as it is stored, before its EXIF orientation and its crop.
- **A brush's radius** is a fraction of the photo's width, both across and down.
- **A radial gradient's edges** are two corners of the turned box around it, as with a crop below. So
  its `bottom` can be above its `top`.
- **A luminance range** goes by how bright the photo is as adjusted so far, on a scale measured on a photo
  Lightroom exported. Lightroom may go by the photo before its edits.
- **A color range's samples** are in CIE Lab, between the least and the most of each number in the
  photo. This is the least certain one.
- **Shapes that overlap** combine like chances, so adding two halves gives three quarters.

### Crop and straighten

Lightroom turns the crop's frame, not the photo, and records two of the frame's corners. So with an
angle, the frame's width isn't `right - left`: `src/crop.rs` has a drawing and the arithmetic. The
corners are fractions of the photo as it is stored, before its EXIF orientation. So for a photo taken
with the camera turned, the crop's left edge can be the top of the photo as people see it.

### How RAW photos are developed

Nearly every camera's sensor has a Bayer pattern: each pixel lies behind a red, a green or a blue filter,
and records only that color. LibRaw reads those numbers from the file, and nothing more. Finding the two
colors each pixel is missing, called demosaicing, is the engine's own step, as LibRaw does it on one
thread. It runs on several threads or on the graphics card, along with the edits:

- **At full size**, a missing color is the mean of the nearest pixels that recorded it, corrected by how
  much the pixel's own color changes around there. This is the method of Malvar, He and Cutler.
- **At half size**, every 2 × 2 pixels make one, as together they recorded every color.
- **Blown-out highlights keep what the sensor still knows.** Green mostly fills up first. Where it has,
  it is taken to be as bright as red and blue, so a bright cloud stays grey rather than turning pink,
  and a lower exposure or highlights slider brings its detail back. Only where all three are full is
  there nothing left to bring back.

LibRaw still develops what isn't such a pattern or needs more than that: Fujifilm's X-Trans sensors,
Foveon's, black-and-white cameras, DNGs that hold every color already, sensors with pixels that aren't
square, and a few models with quirks of their own. Those take as long as they did: 8 s at full size for
X-Trans.

On an M3 Mac, a 24-megapixel CR3 photo takes 0.18 s at full size with the graphics card and 0.22 s without,
where LibRaw took 0.82 s. A 2560-pixel preview of it at half size takes 0.24 s rather than 0.41 s, of which
encoding the WebP is 0.14 s, and a thumbnail 0.08 s rather than 0.27 s. What is left is mostly reading the
file, which only CR3 files let several threads do: a 16-megapixel NEF photo takes 0.15 s to read, and
0.23 s in all at full size rather than 0.59 s.

The frame the camera shows is cut out only after the sensor's data is read. Many of LibRaw's decoders
count the rows they read from the sensor's top rather than the frame's, so with the frame cut out first,
they leave its last rows unread. That showed as a strip of random pixels under photos from older Nikons.

### How RAW photos look

A RAW file is developed with the camera's white balance, and then gets what Lightroom gives every RAW
photo before its first edit:

- **The brightness its file asks for.** Some cameras underexpose on purpose, to keep highlights, and
  record by how much. Files also record how large a number the sensor gives at white.
- **The curve of a finished photo.** One curve fits all the cameras it was measured on, so there is none
  per camera.
- **The frame the camera shows.** A sensor has a few rows and columns more than the camera's own JPEG.
  Crops are measured on that JPEG's frame, so the rest is left out.

It looks like Lightroom's "Adobe Standard" profile, so its colors can differ from the camera's preview.
LibRaw can also brighten each photo by its own histogram, and take its brightest pixel for white. Neither
is done: they would give every photo a different starting point for its exposure setting.

### What it can't read

- DNGs compressed with JPEG XL, which newer iPhones and Lightroom can write. LibRaw needs Adobe's DNG
  SDK for them. Their embedded preview can still be extracted.
- TIFFs compressed with JPEG, and those with a color palette. Sharp reads both.

## Layout

`src/` holds the Rust, with one module per step, and the entry module with the calls Node sees.
Rendering has two halves. Preparing turns the settings into matrices, tables and places on the photo,
without looking at a pixel, and running applies them. So another way to run the edits, such as on the
graphics card, starts from the same numbers. A step knows nothing of the others: it has a type that
holds what it prepared, with a function that changes a row of the photo. A new step is a new module, a
field where the steps are prepared, and a line where they are run. The algorithms a step is built from, such as a filter, go
in a folder named for the step. What several steps use, such as a curve kept as a table, has a module
of its own beside them. Only one module calls LibRaw. It goes through a small C++ file beside
it, because LibRaw's settings are fields of C++ structs whose layout changes between versions. The
calls to libjpeg have a folder of their own, which turns its errors into Rust's: left alone, libjpeg
ends the process over a damaged file. Only the graphics card's folder uses wgpu. The programs the card
runs are `.wgsl` files there, each beside the Rust that starts it. WGSL can't include one file in
another, so each program is a list of files that are joined, and what several share has a folder of its
own. A change to how a step works needs the same change in its program. Never write a tuned number in
WGSL: declare it there with `override`, and pass it from the step's Rust.

`scripts/` holds the build, which first fetches LibRaw's source into `vendor/`. Never edit that
source: the next fetch replaces it. Node loads the addon through the hand-written `index.js` and
`index.d.ts` at the package's root, so update `index.d.ts` when a call changes. The types of masks are
in a file of their own beside it.

The tests make their own small photos, RAW ones included, so no camera files are kept here. What
JavaScript can't see, such as the size a photo is edited at, has tests beside the Rust. Run those with
`cargo test -p prism-photo-engine`; CI doesn't. Tests of the graphics card pass without checking
anything on a computer that has none, as CI's don't, so run them on one that does.

## Building

`pnpm turbo build -F @prism/photo-engine` runs Cargo through [napi-rs](https://napi.rs) and writes a
`.node` file beside `index.js`; the tests build it first. LibRaw, libjpeg, zlib and libwebp are
compiled from source into the addon, so nothing needs installing but Rust and the system's C++
compiler. On Linux, the addon looks for the system's Vulkan library when it starts a graphics card, so
neither building nor running it needs one. `--no-default-features` leaves graphics cards out, and
Cargo then builds without wgpu. A first build takes a minute or two, and Turborepo reuses it until the Rust, the C++ or a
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
