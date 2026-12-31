export { withSidecarRating } from '#edit/sidecar-rating';
export { computeAdjustmentsHash, hasVisualAdjustments } from '#hash';
export type {
  BrushDab,
  BrushMaskShape,
  ColorRangeMaskShape,
  LinearMaskShape,
  LocalAdjustments,
  LuminanceRangeMaskShape,
  MaskGroup,
  MaskOp,
  MaskShape,
  MaskShapeCombination,
  RadialMaskShape,
} from '#mask-types';
export { parseXmpAdjustments } from '#parse/adjustments';
export type {
  AdjustmentsSource,
  ColorAdjustment,
  ColorBand,
  ColorGradingAdjustment,
  CropAdjustment,
  CurvePoint,
  CurvesAdjustment,
  HslBandAdjustment,
  ParametricCurve,
  ParsedAdjustments,
  ParseXmpOptions,
  PhotoAdjustments,
  PhotoMetadata,
  ToneAdjustment,
  UnsupportedAdjustment,
  VignetteAdjustment,
  WhiteBalanceAdjustment,
} from '#types';
