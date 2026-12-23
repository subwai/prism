import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// Renders each app's icons from their vector layers.
// Windows and Linux use a full-bleed circle; macOS uses the margin, corners and shadow of Apple's
// icon template.
const SIZE = 1024;
const VIEW_BOX = `viewBox="0 0 ${SIZE} ${SIZE}"`;

/** Where a layer is drawn on the canvas, when it doesn't fill it. */
interface Placement {
  /** Size, as a fraction of the layer's own. */
  scale: number;
  /** Pixels from the canvas's left edge. */
  left: number;
  /** Pixels from the canvas's top edge. */
  top: number;
}

interface Layer {
  /** Name of the layer's file in `src/`. */
  file: string;
  placement?: Placement;
}

interface AppIcon {
  /** Start of the names of the files it is written to in `icons/`. */
  name: string;
  /** What it is drawn from, bottom first. */
  layers: Layer[];
}

const PRISM: AppIcon = {
  layers: [
    { file: 'background.svg' },
    { file: 'light.svg' },
    { file: 'prism.svg' },
    { file: 'gloss.svg' },
  ],
  name: 'icon',
};
// Prism's icon with the prism a little smaller, to make room for a server under it. The light
// still reaches both edges at this size and place.
const ABOVE_SERVER: Placement = { left: 41, scale: 0.9, top: -22 };
const PRISM_HOST: AppIcon = {
  layers: [
    { file: 'background.svg' },
    { file: 'light.svg', placement: ABOVE_SERVER },
    { file: 'prism.svg', placement: ABOVE_SERVER },
    { file: 'host-server.svg' },
    { file: 'gloss.svg' },
  ],
  name: 'host-icon',
};
// A glass edge, lit along the top and fading out down the sides.
const RIM = `<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.3"/>
      <stop offset="0.4" stop-color="#fff" stop-opacity="0.04"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0.06"/>
    </linearGradient>`;
const RIM_WIDTH = 4;
// Apple's macOS icon grid: an 824-point rounded square centred on a 1024-point canvas.
const MAC_SHAPE = 824;
const MAC_RADIUS = 185.4;
const MAC_SHADOW = { blur: 10, offset: 10, opacity: 0.3 };
const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'src');

function svg(body: string): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">${body}</svg>`,
  );
}

// Reads a layer's SVG. A placed layer gets another view box, the part of the drawing an SVG shows,
// rather than being resized as an image, which would cut off the light where it leaves the canvas.
async function readLayer({ file, placement }: Layer): Promise<Buffer> {
  const drawing = await readFile(path.join(source, file), 'utf8');
  if (!placement) {
    return Buffer.from(drawing);
  }
  if (!drawing.includes(VIEW_BOX)) {
    throw new Error(`${file} must have ${VIEW_BOX} to be placed.`);
  }
  const { left, scale, top } = placement;
  const size = SIZE / scale;
  return Buffer.from(
    drawing.replace(VIEW_BOX, `viewBox="${-left / scale} ${-top / scale} ${size} ${size}"`),
  );
}

async function artwork(icon: AppIcon, shape: string): Promise<Buffer> {
  const [first, ...rest] = await Promise.all(icon.layers.map((layer) => readLayer(layer)));
  return await sharp(first)
    .composite([
      ...rest.map((input) => ({ input })),
      // The mask cuts the stroke in half, leaving its inner side.
      {
        input: svg(
          `<defs>${RIM}</defs><g fill="none" stroke="url(#rim)" stroke-width="${RIM_WIDTH * 2}">${shape}</g>`,
        ),
      },
      { blend: 'dest-in' as const, input: svg(shape) },
    ])
    .png()
    .toBuffer();
}

async function renderCircle(icon: AppIcon): Promise<void> {
  const half = SIZE / 2;
  await sharp(await artwork(icon, `<circle cx="${half}" cy="${half}" r="${half}"/>`))
    .png()
    .toFile(path.join(root, `icons/${icon.name}.png`));
}

async function renderMac(icon: AppIcon): Promise<void> {
  const radius = (MAC_RADIUS * SIZE) / MAC_SHAPE;
  const inset = (SIZE - MAC_SHAPE) / 2;
  const shape = await sharp(
    await artwork(icon, `<rect width="${SIZE}" height="${SIZE}" rx="${radius}"/>`),
  )
    .resize(MAC_SHAPE)
    .toBuffer();
  const shadow = `<filter id="shadow"><feGaussianBlur stdDeviation="${MAC_SHADOW.blur}"/></filter>
      <rect x="${inset}" y="${inset + MAC_SHADOW.offset}" width="${MAC_SHAPE}" height="${MAC_SHAPE}"
        rx="${MAC_RADIUS}" fill-opacity="${MAC_SHADOW.opacity}" filter="url(#shadow)"/>`;
  await sharp(svg(shadow))
    .composite([{ input: shape, left: inset, top: inset }])
    .png()
    .toFile(path.join(root, `icons/${icon.name}-mac.png`));
}

await Promise.all([PRISM, PRISM_HOST].flatMap((icon) => [renderCircle(icon), renderMac(icon)]));
