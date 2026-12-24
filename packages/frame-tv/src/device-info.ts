import { object, optional, safeParse, string } from 'valibot';

/** The port on which a Samsung TV describes itself, over plain HTTP. */
const INFO_PORT = 8001;
const ANSWER_TIMEOUT_MS = 3000;
/** From this model year, a Frame says it is in standby while it shows art. */
const STANDBY_WHILE_SHOWING_ART_SINCE = 25;

const OPTIONAL_TEXT = optional(string());
const DEVICE = object({
  /** The text "true" on a Frame. */
  FrameTVSupport: OPTIONAL_TEXT,
  PowerState: OPTIONAL_TEXT,
  /** The model year and platform, such as `24_PONTUSM_FTV`. */
  model: optional(string(), ''),
  modelName: optional(string(), ''),
  name: optional(string(), 'Samsung TV'),
});
const DEVICE_INFO = object({ device: DEVICE });

/** What a Samsung TV says about itself. */
export interface TVDeviceInfo {
  /** Whether it says it is a Frame. A few other models that can show art say no. */
  isFrame: boolean;
  /**
   * Whether it says it is on. A TV in standby still answers, and may say its art mode is on, so
   * this is checked first.
   */
  isAwake: boolean;
  modelName: string;
  /** The name its owner gave it, such as "Living room". */
  name: string;
}

/** Reads what a TV's answer, parsed from JSON, says about it; `null` if it isn't a TV's. */
export function readDeviceInfo(answer: unknown): TVDeviceInfo | null {
  const result = safeParse(DEVICE_INFO, answer);
  if (!result.success) {
    return null;
  }
  const { FrameTVSupport, PowerState, model, modelName, name } = result.output.device;
  const modelYear = Number(model.split('_')[0]) || 0;
  return {
    isAwake:
      PowerState === undefined ||
      PowerState === 'on' ||
      (PowerState === 'standby' && modelYear >= STANDBY_WHILE_SHOWING_ART_SINCE),
    isFrame: FrameTVSupport === 'true',
    modelName,
    name,
  };
}

/** Asks the device at `address` what it is; `null` if nothing answers there, or no Samsung TV. */
export async function askDeviceInfo(address: string): Promise<TVDeviceInfo | null> {
  try {
    const response = await fetch(`http://${address}:${INFO_PORT}/api/v2/`, {
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    });
    return readDeviceInfo(await response.json());
  } catch {
    return null;
  }
}
