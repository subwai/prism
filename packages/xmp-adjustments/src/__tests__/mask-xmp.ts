import type { MaskGroup } from '#mask-types';
import { parseXmpAdjustments } from '#parse/adjustments';

// Writes mask groups as XMP, the way Lightroom does, for the mask tests.

export function wrapCrs(body: string): string {
  return `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/">${body}</rdf:Description>
</rdf:RDF>`;
}

/** Writes one mask group the way Lightroom does, inside the list called `list`. */
export function writeCorrection(
  masks: string,
  {
    list = 'MaskGroupBasedCorrections',
    settings = 'crs:LocalExposure2012="0.25"',
    range = '',
  }: { list?: string; settings?: string; range?: string } = {},
): string {
  return `<crs:${list}><rdf:Seq><rdf:li>
    <rdf:Description crs:What="Correction" ${settings}>
      <crs:CorrectionMasks><rdf:Seq>${masks}</rdf:Seq></crs:CorrectionMasks>${range}
    </rdf:Description>
  </rdf:li></rdf:Seq></crs:${list}>`;
}

export const ADD = 'crs:MaskBlendMode="0" crs:MaskInverted="false" crs:MaskValue="1"';
export const SUBTRACT = 'crs:MaskBlendMode="1" crs:MaskInverted="false" crs:MaskValue="0"';
export const INTERSECT = 'crs:MaskBlendMode="1" crs:MaskInverted="true" crs:MaskValue="0"';

const LINEAR_EDGES = 'crs:ZeroX="0.4" crs:ZeroY="0.6" crs:FullX="0.4" crs:FullY="0.3"';
const RADIAL_EDGES =
  'crs:Top="0.88" crs:Left="-0.1" crs:Bottom="0.87" crs:Right="1.1" crs:Angle="-15.4" crs:Midpoint="50" crs:Feather="34"';
export const LINEAR = { fullX: 0.4, fullY: 0.3, kind: 'linear', zeroX: 0.4, zeroY: 0.6 } as const;
export const RADIAL = {
  angle: -15.4,
  bottom: 0.87,
  feather: 34,
  kind: 'radial',
  left: -0.1,
  midpoint: 50,
  right: 1.1,
  top: 0.88,
} as const;

export function writeLinear(attributes: string): string {
  return `<rdf:li crs:What="Mask/Gradient" ${attributes} ${LINEAR_EDGES}/>`;
}

export function writeRadial(attributes: string): string {
  return `<rdf:li crs:What="Mask/CircularGradient" ${attributes} ${RADIAL_EDGES}/>`;
}

export function writeSubject(attributes: string): string {
  return `<rdf:li crs:What="Mask/Image" crs:MaskSubType="1" ${attributes}/>`;
}

export function writeStroke(attributes: string, commands: readonly string[]): string {
  const items = commands.map((command) => `<rdf:li>${command}</rdf:li>`).join('');
  return `<rdf:li><rdf:Description crs:What="Mask/Paint" crs:Radius="0.02" crs:Flow="1" crs:CenterWeight="0" ${attributes}>
    <crs:Dabs><rdf:Seq>${items}</rdf:Seq></crs:Dabs>
  </rdf:Description></rdf:li>`;
}

export function writeRange(attributes: string, rangeAttributes: string, points = ''): string {
  return `<rdf:li><rdf:Description crs:What="Mask/RangeMask" ${attributes}>
    <crs:CorrectionRangeMask><rdf:Description crs:Version="3" ${rangeAttributes}>${points}</rdf:Description></crs:CorrectionRangeMask>
  </rdf:Description></rdf:li>`;
}

/** Parses the mask groups in `body`, the inside of the XMP's `rdf:Description`. */
export function parseMaskGroups(body: string): MaskGroup[] | undefined {
  return parseXmpAdjustments(wrapCrs(body)).adjustments.masks;
}
