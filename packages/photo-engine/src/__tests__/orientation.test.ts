import { type Color, expectColor, readColor } from './expect-color';
import { ADDED, maskGroup } from './render-masks';
import { type MaskShape, renderPhoto, type RenderPhotoOptions } from '@prism/photo-engine';
import sharp, { type Sharp } from 'sharp';
import { expect, test } from 'vitest';

// Lightroom measures crops and masks on the photo as it is stored, and only then turns it upright by
// its EXIF orientation. So a photo that is stored turned or mirrored must come out as the same edits
// make it without an orientation, turned upright afterwards.

const [WIDTH, HEIGHT] = [120, 80];

/** A photo whose four quarters have different colors, so no turn or mirroring looks like another. */
function quarters(): Sharp {
  const quarter = (background: string) => ({
    create: { background, channels: 3, height: HEIGHT / 2, width: WIDTH / 2 } as const,
  });
  return sharp({
    create: { background: '#808080', channels: 3, height: HEIGHT, width: WIDTH },
  }).composite([
    { input: quarter('#a04040'), left: WIDTH / 2, top: 0 },
    { input: quarter('#40a040'), left: 0, top: HEIGHT / 2 },
    { input: quarter('#4040a0'), left: WIDTH / 2, top: HEIGHT / 2 },
  ]);
}

function darkening(shape: MaskShape) {
  return maskGroup([shape], { adjustments: { exposure: -2 } });
}

// None of these lies evenly in the photo, so one placed on the upright photo would show.
const EDITS: { name: string; options: Partial<RenderPhotoOptions> }[] = [
  { name: 'a crop', options: { crop: { angle: 0, bottom: 0.8, left: 0.1, right: 0.7, top: 0 } } },
  {
    name: 'a straightened crop',
    options: { crop: { angle: 7, bottom: 0.9, left: 0.15, right: 0.75, top: 0.1 } },
  },
  {
    name: 'a linear gradient',
    options: {
      masks: [
        darkening({ ...ADDED, fullX: 0.1, fullY: 0.1, kind: 'linear', zeroX: 0.6, zeroY: 0.3 }),
      ],
    },
  },
  {
    name: 'a turned radial gradient',
    options: {
      masks: [
        darkening({
          ...ADDED,
          angle: 20,
          bottom: 0.5,
          feather: 20,
          kind: 'radial',
          left: 0,
          midpoint: 50,
          right: 0.6,
          top: 0.1,
        }),
      ],
    },
  },
  {
    name: 'a brush in a crop',
    options: {
      crop: { angle: -5, bottom: 1, left: 0.1, right: 0.8, top: 0.2 },
      masks: [
        darkening({
          ...ADDED,
          dabs: [{ centerX: 0.3, centerY: 0.4, feather: 0, radius: 0.15 }],
          kind: 'brush',
        }),
      ],
    },
  },
];

/** Places all over a photo, as fractions of its size. */
const PLACES = [0.08, 0.3, 0.7, 0.92].flatMap((across) =>
  [0.08, 0.3, 0.7, 0.92].map((down): [number, number] => [across, down]),
);

/** What makes a photo upright for each of EXIF's orientations: a mirroring, then a clockwise turn. */
const TURNS = [
  { degrees: 0, mirrored: true, orientation: 2 },
  { degrees: 180, mirrored: false, orientation: 3 },
  { degrees: 180, mirrored: true, orientation: 4 },
  { degrees: 270, mirrored: true, orientation: 5 },
  { degrees: 90, mirrored: false, orientation: 6 },
  { degrees: 90, mirrored: true, orientation: 7 },
  { degrees: 270, mirrored: false, orientation: 8 },
];

const OUTPUT = { quality: 100, type: 'image/jpeg' } as const;

test.for(EDITS.flatMap(({ name, options }) => TURNS.map((turn) => ({ name, options, turn }))))(
  '$name lies on the stored photo with orientation $turn.orientation',
  async ({ options, turn }) => {
    const stored = await quarters().png().toBuffer();
    const plain = await renderPhoto(stored, { ...options, ...OUTPUT });
    // Without its color profile, or Sharp would convert the colors to sRGB.
    const upright = sharp(plain.data, { ignoreIcc: true })
      .flop(turn.mirrored)
      .rotate(turn.degrees)
      .png();
    const { data, info } = await upright.toBuffer({ resolveWithObject: true });

    const turned = await sharp(stored)
      .withMetadata({ orientation: turn.orientation })
      .png()
      .toBuffer();
    const rendered = await renderPhoto(turned, { ...options, ...OUTPUT });
    expect(rendered).toMatchObject({ height: info.height, width: info.width });
    for (const [across, down] of PLACES) {
      const column = Math.floor(across * info.width);
      const row = Math.floor(down * info.height);
      const color: Color = await readColor(data, column, row);
      await expectColor(rendered.data, [across, down], color);
    }
  },
);

test.for(['jpeg', 'tiff', 'png'] as const)('a crop lies on the stored %s', async (format) => {
  const photo = await quarters()
    .withMetadata({ orientation: 8 })
    .toFormat(format, { quality: 100 })
    .toBuffer();
  // The stored photo's top right quarter. Orientation 8 turns it a quarter to the left.
  const crop = { angle: 0, bottom: 0.5, left: 0.5, right: 1, top: 0 };
  const rendered = await renderPhoto(photo, { ...OUTPUT, crop });
  expect(rendered).toMatchObject({ height: WIDTH / 2, width: HEIGHT / 2 });
  const [red, green, blue] = await readColor(rendered.data, HEIGHT / 4, WIDTH / 4);
  expect(red).toBeGreaterThan(Math.max(green, blue) + 50);
});
