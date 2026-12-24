import { isViewSpec } from '#photos/validate';
import { FRAME_TV_INTERVALS, type FrameTVStartInput, type ViewSpec } from '@prism/shared';
import {
  custom,
  type GenericSchema,
  ipv4,
  maxLength,
  object,
  picklist,
  pipe,
  safeParse,
  string,
} from 'valibot';

const NAME = pipe(string(), maxLength(1024));

const INTERVAL = picklist(FRAME_TV_INTERVALS);
/** An address and nothing else, as it goes into URLs. */
const ADDRESS = pipe(string(), ipv4('Enter the TV’s IP address, such as 192.168.1.20.'));
const PLACE = object({ address: ADDRESS, name: NAME });

/** What the window asks to show; typed as `FrameTVStartInput`, so the two cannot drift apart. */
const START_INPUT: GenericSchema<unknown, FrameTVStartInput> = object({
  folderName: NAME,
  intervalMinutes: INTERVAL,
  spec: custom<ViewSpec>(isViewSpec),
  tv: PLACE,
});

/** Checks what the window asks to show on a TV. */
export function requireStartInput(value: unknown): asserts value is FrameTVStartInput {
  const result = safeParse(START_INPUT, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
}
