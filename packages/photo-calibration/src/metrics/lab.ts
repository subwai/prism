/**
 * A color in CIE Lab, which is laid out so that equal distances look about equally different:
 * lightness from 0 to 100, then green to red, then blue to yellow. Grey is 0 in the last two.
 */
export type Lab = readonly [lightness: number, greenToRed: number, blueToYellow: number];

/** The light each stored value, from 0 to 255, stands for, by the curve Display P3 shares with sRGB. */
const LIGHT = Float64Array.from({ length: 256 }, (_none, stored) => {
  const value = stored / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/**
 * How much red, green and blue light in Display P3 add to one of the three numbers of CIE XYZ, which
 * describes any color by how the eye responds to it.
 */
type LightWeights = readonly [red: number, green: number, blue: number];

const X_WEIGHTS: LightWeights = [0.4865709, 0.2656677, 0.1982173];
/** Y is how bright the light is. */
const Y_WEIGHTS: LightWeights = [0.2289746, 0.6917385, 0.0792869];
const Z_WEIGHTS: LightWeights = [0, 0.0451134, 1.0439444];

/** Lab's curve from light to how bright it looks: a cube root with a straight start. */
function perceived(light: number): number {
  return light > 216 / 24_389 ? Math.cbrt(light) : ((24_389 / 27) * light + 16) / 116;
}

/** Converts a Display P3 color, whose channels go from 0 to 255, to Lab. */
export function displayP3ToLab(red: number, green: number, blue: number): Lab {
  const redLight = LIGHT[red] ?? 0;
  const greenLight = LIGHT[green] ?? 0;
  const blueLight = LIGHT[blue] ?? 0;
  /** One number of XYZ as a part of what it is for white, on Lab's curve. */
  const partOfWhite = ([forRed, forGreen, forBlue]: LightWeights) =>
    perceived(
      (forRed * redLight + forGreen * greenLight + forBlue * blueLight) /
        (forRed + forGreen + forBlue),
    );
  const partOfX = partOfWhite(X_WEIGHTS);
  const partOfY = partOfWhite(Y_WEIGHTS);
  const partOfZ = partOfWhite(Z_WEIGHTS);
  return [116 * partOfY - 16, 500 * (partOfX - partOfY), 200 * (partOfY - partOfZ)];
}
