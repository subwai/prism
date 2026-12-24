/**
 * What went wrong with a TV:
 * - `unreachable`: nothing answers at its address, as when it is off, asleep or elsewhere;
 * - `not-allowed`: its owner has not allowed Prism, or the TV has forgotten that they did;
 * - `no-answer`: it is connected, but did not answer in time;
 * - `storage-full`: it has no room for another picture;
 * - `refused`: it answered with some other error.
 */
export type FrameTVErrorKind =
  | 'unreachable'
  | 'not-allowed'
  | 'no-answer'
  | 'storage-full'
  | 'refused';

const MESSAGES: Record<FrameTVErrorKind, string> = {
  'no-answer': 'The TV did not answer.',
  'not-allowed': 'The TV has not allowed Prism. Choose Allow on the TV when it asks.',
  refused: 'The TV refused the picture.',
  'storage-full': 'The TV has no room for more pictures. Delete some from My Photos on the TV.',
  unreachable: 'The TV can’t be reached. It may be off, or on another network.',
};

/** A problem with a TV, with a message to show the person. */
export class FrameTVError extends Error {
  constructor(
    readonly kind: FrameTVErrorKind,
    options?: ErrorOptions,
  ) {
    super(MESSAGES[kind], options);
    this.name = 'FrameTVError';
  }
}
