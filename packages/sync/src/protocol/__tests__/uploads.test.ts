import {
  buildUploadPath,
  isCheckableContentHash,
  parseUploadPath,
  UploadStateSchema,
} from '#protocol/uploads';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';

const HASH = `sha256-4mib-blocks:${'ab'.repeat(32)}`;

describe('upload paths', () => {
  it('names an upload by its hash and size, and reads it back', () => {
    const path = buildUploadPath({ contentHash: HASH, sizeBytes: 185_000_000 });
    expect(path).toBe(`/api/v1/uploads/${HASH}/185000000`);
    expect(parseUploadPath(path)).toEqual({
      kind: 'upload',
      upload: { contentHash: HASH, sizeBytes: 185_000_000 },
    });
  });

  it('tells other paths from upload paths that cannot be read', () => {
    expect(parseUploadPath('/api/v1/status').kind).toBe('not-an-upload');
    expect(parseUploadPath(`/api/v1/uploads/${HASH}`).kind).toBe('invalid');
    expect(parseUploadPath(`/api/v1/uploads/${HASH}/12/extra`).kind).toBe('invalid');
    expect(parseUploadPath(`/api/v1/uploads/${HASH}/-1`).kind).toBe('invalid');
    expect(parseUploadPath(`/api/v1/uploads/${HASH}/012`).kind).toBe('invalid');
    expect(parseUploadPath('/api/v1/uploads/not-a-hash/12').kind).toBe('invalid');
  });

  it('checks only hashes of the algorithm it knows', () => {
    expect(isCheckableContentHash(HASH)).toBe(true);
    expect(isCheckableContentHash(`blake3:${'ab'.repeat(32)}`)).toBe(false);
    expect(isCheckableContentHash('sha256:abcd')).toBe(false);
    // Another algorithm still names an upload, so the host can say it can't check it.
    expect(parseUploadPath(`/api/v1/uploads/blake3:${'ab'.repeat(32)}/12`).kind).toBe('upload');
  });

  it('reads each state the host answers with', () => {
    for (const state of [
      { kind: 'receiving', receivedBytes: 10 },
      { kind: 'verified' },
      { kind: 'wrong-offset', receivedBytes: 4 },
      { kind: 'wrong-hash' },
    ]) {
      expect(safeParse(UploadStateSchema, state).success).toBe(true);
    }
  });
});
