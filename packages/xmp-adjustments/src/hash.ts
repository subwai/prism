import { extractVisualPayload } from '#canonicalize';
import type { PhotoAdjustments } from '#types';
import { normalizeZero } from '#xml/rdf';
import { createHash } from 'node:crypto';

// 32 hex chars (128 bits of SHA-256) keeps `entries.adjustments_hash` and IPC rows compact
// across a 2M-photo library while keeping collision risk negligible.
const HASH_HEX_LENGTH = 32;

/** Returns `true` when `adjustments` carries at least one active visual adjustment to render. */
export function hasVisualAdjustments(adjustments: PhotoAdjustments): boolean {
  return extractVisualPayload(adjustments) !== undefined;
}

/**
 * Computes a deterministic 32-char SHA-256 hex digest of the active visual adjustments,
 * or `null` when no visual adjustments apply (including when `alreadyApplied` is true).
 *
 * Non-rendering metadata (`hasSettings`, `metadata`, `processVersion`, `unsupported`) is excluded so
 * cache keys only change when rendered pixels would change.
 */
export function computeAdjustmentsHash(adjustments: PhotoAdjustments): string | null {
  const payload = extractVisualPayload(adjustments);
  if (payload === undefined) {
    return null;
  }
  const canonicalJson = serializeCanonicalJson(payload);
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex').slice(0, HASH_HEX_LENGTH);
}

/** Serializes a JSON-compatible value with object keys sorted by UTF-16 code units. */
function serializeCanonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return JSON.stringify(normalizeZero(value));
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeCanonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .toSorted(compareByCharacterCodes);
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${serializeCanonicalJson(record[key])}`,
    );
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

function compareByCharacterCodes(first: string, second: string): number {
  if (first === second) {
    return 0;
  }
  return first < second ? -1 : 1;
}
