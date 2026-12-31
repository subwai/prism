import type { StoredAdjustments } from '#rendering/active-adjustments';
import type { AdjustmentsSummary } from '@prism/shared';
import type {
  ColorAdjustment,
  CropAdjustment,
  CurvesAdjustment,
  PhotoAdjustments,
  ToneAdjustment,
  UnsupportedAdjustment,
  WhiteBalanceAdjustment,
} from '@prism/xmp-adjustments';

/** An edit's name and its value in words, or `undefined` for one that was not made. */
type Edit = [name: string, value: string | undefined];

const UNSUPPORTED_NAMES: Record<UnsupportedAdjustment, string> = {
  'ai-mask': 'AI masks',
  'denoise-ai': 'AI noise reduction',
  healing: 'healing spots',
  'lens-profile': 'lens corrections',
  'red-eye': 'red-eye fixes',
  transform: 'perspective corrections',
};

const SLIDER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
  signDisplay: 'exceptZero',
});
const EXPOSURE = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const DEGREES = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const KELVIN = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** Where a slider was moved to, such as "+20". */
function sliderText(value: number | undefined): string | undefined {
  return value === undefined ? undefined : SLIDER.format(value);
}

/** `words` as one phrase, such as "Red, blue", or `undefined` without any. */
function listText(words: string[]): string | undefined {
  const text = words.join(', ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}

function cropEdits({ angle, bottom, left, right, top }: CropAdjustment): Edit[] {
  const isCropped = top > 0 || left > 0 || bottom < 1 || right < 1;
  const direction = angle > 0 ? 'clockwise' : 'counterclockwise';
  return [
    ['Crop', isCropped ? 'Cropped' : undefined],
    ['Straighten', angle === 0 ? undefined : `${DEGREES.format(Math.abs(angle))}° ${direction}`],
  ];
}

function whiteBalanceText(whiteBalance: WhiteBalanceAdjustment): string | undefined {
  switch (whiteBalance.kind) {
    case 'as-shot': {
      return undefined;
    }
    case 'absolute': {
      const { temperature, tint } = whiteBalance;
      return `${KELVIN.format(temperature)} K, tint ${SLIDER.format(tint)}`;
    }
    case 'relative': {
      const { temperature, tint } = whiteBalance;
      return `Temperature ${SLIDER.format(temperature)}, tint ${SLIDER.format(tint)}`;
    }
    // No default
  }
}

function toneEdits(tone: ToneAdjustment): Edit[] {
  return [
    ['Exposure', tone.exposure === undefined ? undefined : EXPOSURE.format(tone.exposure)],
    ['Contrast', sliderText(tone.contrast)],
    ['Highlights', sliderText(tone.highlights)],
    ['Shadows', sliderText(tone.shadows)],
    ['Whites', sliderText(tone.whites)],
    ['Blacks', sliderText(tone.blacks)],
  ];
}

/** Which of the tone curve's parts were changed: its sliders, its points or a color's own curve. */
function curvesText({ blue, green, parametric, red, rgb }: CurvesAdjustment): string | undefined {
  return listText([
    ...(parametric ? ['sliders'] : []),
    ...(rgb ? ['points'] : []),
    ...(red ? ['red'] : []),
    ...(green ? ['green'] : []),
    ...(blue ? ['blue'] : []),
  ]);
}

function colorEdits(color: ColorAdjustment): Edit[] {
  return [
    ['Vibrance', sliderText(color.vibrance)],
    ['Saturation', sliderText(color.saturation)],
    ['Black & white', color.convertToGrayscale ? 'On' : undefined],
    ['Black & white mix', listText(Object.keys(color.grayMixer ?? {}))],
    ['Color mixer', listText(Object.keys(color.hsl ?? {}))],
    ['Color grading', color.colorGrading ? 'Adjusted' : undefined],
  ];
}

/** The edits of `settings`, in the order of Lightroom's panels. */
function editsOf(settings: PhotoAdjustments): Edit[] {
  const { color, crop, curves, masks, tone, vignette, whiteBalance } = settings;
  return [
    ...(crop ? cropEdits(crop) : []),
    ['White balance', whiteBalance && whiteBalanceText(whiteBalance)],
    ...(tone ? toneEdits(tone) : []),
    ['Tone curve', curves && curvesText(curves)],
    ...(color ? colorEdits(color) : []),
    ['Vignette', sliderText(vignette?.amount)],
    ['Masks', masks && String(masks.length)],
  ];
}

/**
 * What the catalog has `stored` of a photo's edits, in words, or `null` if there are none. It is
 * made here rather than in the window, as the settings of a brushed mask can be large.
 */
export function summarizeAdjustments(stored: StoredAdjustments | null): AdjustmentsSummary | null {
  if (!stored || stored.adjustmentsJson === null) {
    return null;
  }
  const settings = JSON.parse(stored.adjustmentsJson) as PhotoAdjustments;
  const fields = editsOf(settings).flatMap(([name, value]) => (value ? [{ name, value }] : []));
  // A host with a newer version of Prism can list features this one has no name for.
  const unsupported = (settings.unsupported ?? [])
    .filter((feature) => Object.hasOwn(UNSUPPORTED_NAMES, feature))
    .map((feature) => UNSUPPORTED_NAMES[feature]);
  return fields.length > 0 || unsupported.length > 0 ? { fields, unsupported } : null;
}
