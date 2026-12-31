import type { Lab } from '#metrics/lab';

const FULL_TURN = 360;
const HALF_TURN = 180;
/** 25 to the power of 7, a constant of the formula. */
const CHROMA_SCALE = 25 ** 7;

const toRadians = (degrees: number) => (degrees * Math.PI) / HALF_TURN;
const cosine = (degrees: number) => Math.cos(toRadians(degrees));

/** From 0 for greys to 1 for vivid colors. */
function vividness(chroma: number): number {
  return Math.sqrt(chroma ** 7 / (chroma ** 7 + CHROMA_SCALE));
}

/** The direction of a color around the color wheel, from 0 to 360 degrees. Grey has none: 0. */
function hueAngle(greenToRed: number, blueToYellow: number): number {
  const angle = (Math.atan2(blueToYellow, greenToRed) * HALF_TURN) / Math.PI;
  return angle < 0 ? angle + FULL_TURN : angle;
}

/** How far to turn from one hue to the other the short way around, from -180 to 180 degrees. */
function hueTurn(from: number, to: number): number {
  const turn = to - from;
  if (Math.abs(turn) <= HALF_TURN) {
    return turn;
  }
  return turn > 0 ? turn - FULL_TURN : turn + FULL_TURN;
}

/** The hue halfway between two, the short way around. */
function middleHue(one: number, other: number): number {
  const middle = (one + other) / 2;
  if (Math.abs(one - other) <= HALF_TURN) {
    return middle;
  }
  return middle < HALF_TURN ? middle + HALF_TURN : middle - HALF_TURN;
}

/**
 * How different two colors look, as CIEDE2000 ΔE: 0 for the same color, about 1 for the least a
 * person can see, and 100 from black to white.
 *
 * The steps and numbers are the standard's. They follow Sharma, Wu and Dalal, "The CIEDE2000
 * Color-Difference Formula" (2005), whose test colors the tests use.
 */
export function ciede2000(one: Lab, other: Lab): number {
  const [lightness1, a1, b1] = one;
  const [lightness2, a2, b2] = other;

  // Near grey, Lab's green to red is too coarse, so the standard stretches it there.
  const stretch = 1.5 - vividness((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2) / 2;
  const chroma1 = Math.hypot(a1 * stretch, b1);
  const chroma2 = Math.hypot(a2 * stretch, b2);
  const hue1 = hueAngle(a1 * stretch, b1);
  const hue2 = hueAngle(a2 * stretch, b2);
  const hasGrey = chroma1 * chroma2 === 0;

  const lightnessDifference = lightness2 - lightness1;
  const chromaDifference = chroma2 - chroma1;
  const turn = hasGrey ? 0 : hueTurn(hue1, hue2);
  const hueDifference = 2 * Math.sqrt(chroma1 * chroma2) * Math.sin(toRadians(turn / 2));

  const lightness = (lightness1 + lightness2) / 2;
  const chroma = (chroma1 + chroma2) / 2;
  const hue = hasGrey ? hue1 + hue2 : middleHue(hue1, hue2);

  // The eye forgives more in light, dark and vivid colors, and in some hues, than in mid greys.
  const fromMiddle = (lightness - 50) ** 2;
  const lightnessTolerance = 1 + (0.015 * fromMiddle) / Math.sqrt(20 + fromMiddle);
  const chromaTolerance = 1 + 0.045 * chroma;
  const hueSensitivity =
    1 -
    0.17 * cosine(hue - 30) +
    0.24 * cosine(2 * hue) +
    0.32 * cosine(3 * hue + 6) -
    0.2 * cosine(4 * hue - 63);
  const hueTolerance = 1 + 0.015 * chroma * hueSensitivity;

  // In blues, a change of vividness looks like a change of hue, so the two are weighed together.
  const blueness = Math.exp(-(((hue - 275) / 25) ** 2));
  const blueRotation = -2 * vividness(chroma) * Math.sin(toRadians(60 * blueness));

  const lightnessTerm = lightnessDifference / lightnessTolerance;
  const chromaTerm = chromaDifference / chromaTolerance;
  const hueTerm = hueDifference / hueTolerance;
  return Math.sqrt(
    lightnessTerm ** 2 + chromaTerm ** 2 + hueTerm ** 2 + blueRotation * chromaTerm * hueTerm,
  );
}
