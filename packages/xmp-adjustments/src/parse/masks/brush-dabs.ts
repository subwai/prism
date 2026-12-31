import type { BrushDab } from '#mask-types';
import {
  CRS_NAMESPACE,
  parseFiniteNumber,
  readCrsNumber,
  readPropertyElement,
  readRdfContainerItems,
  roundToMillionths,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const DEFAULT_HARDNESS = 0.5;

/** The brush as it is set at one point of a stroke. All but the radius go from 0 to 1. */
interface BrushState {
  radius: number;
  flow: number;
  hardness: number;
}

/**
 * Decodes the dabs of one brush stroke (`Mask/Paint`).
 *
 * `crs:Dabs` is a list of short commands, run in order:
 *
 * - `d 0.25 0.5` puts a dab at that x and y. Older versions write `M` instead of `d`.
 * - `r 0.018` changes the radius of the dabs that follow, `f 0.8` their flow and `h 0.5` their
 *   hardness. The stroke's own properties give the values it starts with.
 *
 * `density` is the coverage the stroke builds up to, from 0 to 1.
 */
export function decodeBrushDabs(stroke: XmlElement, density: number): BrushDab[] {
  const brush: BrushState = {
    flow: readCrsNumber([stroke], 'Flow') ?? 1,
    // How much of the brush is at full strength, from its center out.
    hardness: readCrsNumber([stroke], 'CenterWeight') ?? DEFAULT_HARDNESS,
    radius: readCrsNumber([stroke], 'Radius') ?? 0,
  };

  const dabs: BrushDab[] = [];
  const commands = readPropertyElement([stroke], CRS_NAMESPACE, 'Dabs');
  for (const item of readRdfContainerItems(commands)) {
    const [command, ...values] = item.text.trim().split(/\s+/u);
    const [first, second] = values.map((value) => parseFiniteNumber(value));
    if (first === undefined) {
      continue;
    }
    switch (command) {
      case 'd':
      case 'M': {
        if (second !== undefined && brush.radius > 0) {
          dabs.push(createDab({ brush, centerX: first, centerY: second, density }));
        }
        break;
      }
      case 'r': {
        brush.radius = first;
        break;
      }
      case 'f': {
        brush.flow = first;
        break;
      }
      case 'h': {
        brush.hardness = first;
        break;
      }
      default: {
        break;
      }
    }
  }
  return dabs;
}

function createDab(options: {
  brush: BrushState;
  centerX: number;
  centerY: number;
  density: number;
}): BrushDab {
  const { brush, centerX, centerY, density } = options;
  return {
    centerX,
    centerY,
    feather: roundToMillionths((1 - brush.hardness) * 100),
    radius: brush.radius,
    // A stroke can have thousands of dabs, so the usual values are left out.
    ...(brush.flow === 1 ? {} : { flow: roundToMillionths(brush.flow * 100) }),
    ...(density === 1 ? {} : { density: roundToMillionths(density * 100) }),
  };
}
