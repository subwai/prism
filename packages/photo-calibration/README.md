# @prism/photo-calibration

Compares what Prism makes of a photo's Lightroom edits with what Lightroom itself makes of them. It
gives each photo a few scores, and writes a page to compare the images by eye. Use it to tune the
engine's sliders, and to see that improving one doesn't make another worse.

It runs only when you ask for it. No photos are kept in Git, and neither CI nor the app uses it.

## Prepare the photos

Put the photos in a folder of their own, outside this repository. About 15 to 25 are enough: a few
RAW (CR3, NEF, DNG), JPEG and TIFF photos with one slider moved each, so a bad score points at one
step, and a few with real edits. Each photo is up to three files that share a name:

| File                  | What it is                                                                   |
| --------------------- | ---------------------------------------------------------------------------- |
| `beach.CR3`           | The original, in any format the engine reads.                                |
| `beach.xmp`           | Its Lightroom edits. Leave it out if they are inside the photo, as in a DNG. |
| `beach.reference.jpg` | Lightroom's export of the edited photo, as a JPEG or a PNG.                  |

In Lightroom Classic:

1. Copy the originals into the folder first, and import them from there, so your library stays as it
   is.
2. Edit them, select them all, and choose **Metadata › Save Metadata to Files**. This writes the
   `.xmp` files, or puts the edits inside a JPEG, TIFF or DNG.
3. Export them to another folder with these settings, then move the exports in beside the originals
   as `<name>.reference.jpg`:
   - **Image Format:** JPEG, quality 100
   - **Color Space:** Display P3. An export in another color space is converted, and the
     command says so, but sRGB has already lost the most vivid colors, which then score as different.
   - **Resize to Fit:** off, so the size of a crop can be checked to the pixel
   - **Output Sharpening** and **Watermarking:** off

Only the original's own name may lie beside it: with both `beach.CR3` and `beach.jpg` there, it isn't
clear which one the export is of, and the photo is skipped.

## Run it

```sh
pnpm turbo build -F @prism/photo-engine
pnpm -F @prism/photo-calibration calibrate ~/Pictures/calibration --out ~/Desktop/calibration
```

Build first after every change to the Rust code, or the scores are those of the last build. The
folder can also come from `PRISM_CALIBRATION_DIR`. Without `--out`, the page goes in `out/` here,
which Git ignores. The originals are only read.

`--cpu` runs the edits on the processor only, and `--gpu` on the graphics card, or the photo fails where
none works. Without either, the engine chooses, as it does in the app. Both should score the same, so run
each once after changing a step. The table and the page say which was used.

The command prints a table and writes `report.html`, a single file with the original, Lightroom's
export, Prism's output and a heatmap of where they differ. It fails when a photo couldn't be scored,
but not for a bad score: how close is close enough is for you to judge. To see what a change did,
write the reports from before and after it to two folders.

## What the scores mean

The colors and detail are compared with both images shrunk to at most 1,000 pixels. That evens out
noise and sharpening, which Lightroom applies to RAW photos by default and Prism doesn't.

- **ΔE median and 95%**: how different the colors look, by the CIEDE2000 formula. Half of the pixels
  differ by less than the first number, and 95% by less than the second. About 1 is the least a
  person can see, 2 to 3 is hard to notice, and over 10 is plainly another color.
- **SSIM**: how alike the detail is. 1 is the same. Halos and lost texture lower it.
- **Size off by**: how many pixels wider and taller Prism's image is, at full size. More than one
  pixel is marked `(!)`, and means that the crop is wrong or the export was resized. The other scores
  then compare parts of the photo that don't line up.
- **Mean R / G / B off by**: how much brighter Prism's red, green and blue are on average, of 255. All
  three off alike is a difference in brightness, and one apart from the others is a color cast.
- **Histogram R / G / B**: which part of the pixels would have to change for both images to have the
  same histogram, from 0 to 1.

Edits the engine has no step for, such as a mask's sharpness, are left out of Prism's output without
a word, so check **Edits** under a photo in the report before blaming a bad score on the steps it
has. The page names the ones Prism never shows, such as AI masks.

## How it is organized

`src/run.ts` is the command. It loads the rest through Vite, as the XMP parser is TypeScript that Node
can't load by itself. The files beside it are the steps, from finding the photos to scoring one.

- `src/metrics/` holds the arithmetic of the scores. It works on plain arrays of pixels, and knows nothing
  of files, Sharp or the engine, so its tests are quick and need no photos.
- `src/report/` holds what the command prints and writes. It takes scores and works out none.

Photos are rendered one at a time, as a large RAW photo takes hundreds of megabytes. Tests here cover
the arithmetic, the command line and the page's text. Never add one that decodes a photo, as CI runs them on every change.

No other package may depend on this one. Turborepo counts what `@prism/photo-engine` depends on as part
of the root package, so with this harness or the XMP parser among it, every change to them would run
every check and compile the Rust again.
