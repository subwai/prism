import {
  buildSnapshotResponseHeaders,
  evaluateSnapshotDownloadRequest,
} from '#snapshots/snapshot-headers';
import {
  buildSnapshotDownloadHeaders,
  parseSnapshotResponseHeaders,
  PRISM_HEADERS,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotMetadata,
} from '@prism/sync';
import { describe, expect, it } from 'vitest';

const SAMPLE_META: SnapshotMetadata = {
  catalogEpoch: 'epoch-abc',
  changeNumber: 42,
  compressedBytes: 1000,
  compression: 'zstd',
  createdMs: 1_700_000_000_000,
  formatVersion: SNAPSHOT_FORMAT_VERSION,
  libraryId: 'lib-1',
  migrations: ['20261108_initial'],
  rawBytes: 4096,
  sha256: 'deadbeef01234567',
};

describe('snapshot headers and precondition evaluation', () => {
  it('plans a full 200 download when no Range header is present', () => {
    const plan = evaluateSnapshotDownloadRequest(
      buildSnapshotDownloadHeaders({ expectedEpoch: SAMPLE_META.catalogEpoch }),
      SAMPLE_META,
    );
    expect(plan).toEqual({ end: 999, kind: 'full', start: 0, totalBytes: 1000 });
  });

  it('plans a partial 206 download for valid Range + matching If-Match + matching epoch', () => {
    const headers = buildSnapshotDownloadHeaders({
      expectedEpoch: SAMPLE_META.catalogEpoch,
      expectedSha256: SAMPLE_META.sha256,
      range: { start: 250 },
    });
    expect(evaluateSnapshotDownloadRequest(headers, SAMPLE_META)).toEqual({
      end: 999,
      kind: 'partial',
      start: 250,
      totalBytes: 1000,
    });
  });

  it('rejects mismatched epoch or If-Match with precondition-failed (412)', () => {
    expect(
      evaluateSnapshotDownloadRequest({ [PRISM_HEADERS.catalogEpoch]: 'old-epoch' }, SAMPLE_META),
    ).toMatchObject({ kind: 'precondition-failed' });

    expect(
      evaluateSnapshotDownloadRequest({ 'if-match': '"wrong-hash"' }, SAMPLE_META),
    ).toMatchObject({ kind: 'precondition-failed' });
  });

  it('falls back to full 200 when If-Range does not match the current strong ETag', () => {
    expect(
      evaluateSnapshotDownloadRequest(
        { 'if-range': '"stale-hash"', range: 'bytes=100-199' },
        SAMPLE_META,
      ),
    ).toEqual({ end: 999, kind: 'full', start: 0, totalBytes: 1000 });

    expect(
      evaluateSnapshotDownloadRequest(
        { 'if-range': `"${SAMPLE_META.sha256}"`, range: 'bytes=100-199' },
        SAMPLE_META,
      ),
    ).toEqual({ end: 199, kind: 'partial', start: 100, totalBytes: 1000 });
  });

  it('rejects invalid or out-of-bounds byte ranges with range-not-satisfiable (416)', () => {
    expect(evaluateSnapshotDownloadRequest({ range: 'bytes=1000-' }, SAMPLE_META)).toEqual({
      kind: 'range-not-satisfiable',
      totalBytes: 1000,
    });

    expect(evaluateSnapshotDownloadRequest({ range: 'bytes=abc-def' }, SAMPLE_META)).toEqual({
      kind: 'range-not-satisfiable',
      totalBytes: 1000,
    });
  });

  it('builds response headers that round-trip through parseSnapshotResponseHeaders', () => {
    const headers = buildSnapshotResponseHeaders({
      contentLength: 500,
      contentRange: { end: 999, start: 500, total: 1000 },
      meta: SAMPLE_META,
    });
    expect(headers.etag).toBe(`"${SAMPLE_META.sha256}"`);
    expect(headers['accept-ranges']).toBe('bytes');
    expect(headers['content-length']).toBe('500');
    expect(parseSnapshotResponseHeaders(headers)).toEqual({
      catalogEpoch: SAMPLE_META.catalogEpoch,
      changeNumber: SAMPLE_META.changeNumber,
      contentRange: { end: 999, start: 500, total: 1000 },
      formatVersion: SAMPLE_META.formatVersion,
      sha256: SAMPLE_META.sha256,
    });
  });
});
