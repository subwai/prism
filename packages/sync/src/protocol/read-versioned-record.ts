import { PositiveInt } from '#protocol/primitives';
import { type GenericSchema, looseObject, safeParse } from 'valibot';

export type VersionedRecordResult<Value> =
  | { kind: 'valid'; value: Value }
  /** The record is in a format this build can't read. */
  | { formatVersion: number; kind: 'unknown-version' }
  | { issues: readonly string[]; kind: 'malformed' };

/** Only the version, read first so a newer record is reported as unknown rather than malformed. */
const FormatVersionSchema = looseObject({ formatVersion: PositiveInt });

/** Checks the format version of a record another machine wrote, and then its fields. Never throws. */
export function readVersionedRecord<Value>(
  record: unknown,
  expected: { readableFormats: readonly number[]; schema: GenericSchema<unknown, Value> },
): VersionedRecordResult<Value> {
  const version = safeParse(FormatVersionSchema, record);
  if (!version.success) {
    return { issues: version.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  const { formatVersion } = version.output;
  if (!expected.readableFormats.includes(formatVersion)) {
    return { formatVersion, kind: 'unknown-version' };
  }
  const parsed = safeParse(expected.schema, record);
  if (!parsed.success) {
    return { issues: parsed.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  return { kind: 'valid', value: parsed.output };
}
