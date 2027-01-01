import type { RenderAcceleration } from '@prism/photo-engine';
import { parseArgs } from 'node:util';

const USAGE =
  'Usage: pnpm -F @prism/photo-calibration calibrate <folder> [--out <folder>] [--cpu | --gpu]\n' +
  'PRISM_CALIBRATION_DIR can name the folder of photos instead.';

/** What a command asks for. */
export interface CalibrationCommand {
  /** What runs the edits. */
  acceleration: RenderAcceleration;
  /** The folder of photos, as it was typed. */
  folder: string;
  /** The folder to write the report to, as it was typed. */
  out?: string;
}

function chooseAcceleration(cpu: boolean, gpu: boolean): RenderAcceleration {
  if (cpu && gpu) {
    throw new Error('Choose either --cpu or --gpu, not both.');
  }
  if (cpu) {
    return 'cpu';
  }
  return gpu ? 'gpu' : 'auto';
}

/**
 * Reads the words after the command. `defaultFolder` is for a command that names no folder. Throws an
 * error for a person to read if they can't be followed.
 */
export function readCommandLine(words: string[], defaultFolder?: string): CalibrationCommand {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: words,
    options: {
      cpu: { default: false, type: 'boolean' },
      gpu: { default: false, type: 'boolean' },
      out: { type: 'string' },
    },
  });
  const acceleration = chooseAcceleration(values.cpu, values.gpu);
  const [folder = defaultFolder] = positionals;
  if (!folder) {
    throw new Error(USAGE);
  }
  return { acceleration, folder, ...(values.out === undefined ? {} : { out: values.out }) };
}
