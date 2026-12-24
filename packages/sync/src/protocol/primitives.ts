import { MAX_PORT, MIN_PORT, type Rating, RATINGS } from '@prism/shared';
import {
  type GenericSchema,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  nullable,
  number,
  picklist,
  pipe,
  safeInteger,
  safeParse,
  string,
} from 'valibot';

/** The Host API's paths. */
export const HOST_API_PATHS = {
  activity: '/api/v1/activity',
  capabilities: '/api/v1/capabilities',
  catalogChanges: '/api/v1/catalog/changes',
  entryNumbers: '/api/v1/catalog/entry-numbers',
  events: '/api/v1/events',
  foldersBrowse: '/api/v1/folders/browse',
  handOver: '/api/v1/hand-over',
  handOverPages: '/api/v1/hand-over/pages',
  originalPrefix: '/api/v1/originals/',
  pairingFinish: '/api/v1/pairing/finish',
  pairingStart: '/api/v1/pairing/start',
  previewPrefix: '/api/v1/previews/',
  snapshotDownload: '/api/v1/catalog/snapshot',
  snapshotMeta: '/api/v1/catalog/snapshot/meta',
  status: '/api/v1/status',
  thumbnailsStream: '/api/v1/thumbnails/stream',
  /** Followed by `<content hash>/<size>`; see `buildUploadPath`. */
  uploadPrefix: '/api/v1/uploads/',
} as const;

export const MAX_SHORT_TEXT = 512;
/** The longest path any of the systems Prism runs on allows. */
export const MAX_PATH_TEXT = 32_768;
const MAX_BASE64_KEY = 4096;

export const NonNegativeInt = pipe(number(), safeInteger(), minValue(0));
export const PositiveInt = pipe(number(), safeInteger(), minValue(1));
export const PortSchema = pipe(number(), safeInteger(), minValue(MIN_PORT), maxValue(MAX_PORT));
export const FiniteNumber = number();
export const NonEmptyShortText = pipe(string(), nonEmpty(), maxLength(MAX_SHORT_TEXT));
export const PathText = pipe(string(), nonEmpty(), maxLength(MAX_PATH_TEXT));
export const Base64Field = pipe(string(), nonEmpty(), maxLength(MAX_BASE64_KEY));
export const RatingSchema: GenericSchema<unknown, Rating | null> = nullable(picklist(RATINGS));

/** Error thrown when an incoming wire payload fails schema validation. */
export class ProtocolValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues[0] ?? 'Invalid protocol message.');
    this.name = 'ProtocolValidationError';
    this.issues = issues;
  }
}

/** Parses `value` with `schema`, throwing `ProtocolValidationError` on invalid input. */
export function parseProtocolMessage<Schema extends GenericSchema>(
  schema: Schema,
  value: unknown,
): InferOutput<Schema> {
  const result = safeParse(schema, value);
  if (!result.success) {
    throw new ProtocolValidationError(result.issues.map((issue) => issue.message));
  }
  return result.output;
}

/** Parses `value` with `schema` without throwing. */
export function safeParseProtocolMessage<Schema extends GenericSchema>(
  schema: Schema,
  value: unknown,
): { kind: 'valid'; value: InferOutput<Schema> } | { issues: readonly string[]; kind: 'invalid' } {
  const result = safeParse(schema, value);
  if (!result.success) {
    return { issues: result.issues.map((issue) => issue.message), kind: 'invalid' };
  }
  return { kind: 'valid', value: result.output };
}

/** Parses JSON text, returning `undefined` for text that isn't JSON so a schema reports it. */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
