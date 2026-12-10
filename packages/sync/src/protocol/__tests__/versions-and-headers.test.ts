import {
  buildOriginalRangeHeaders,
  buildSnapshotDownloadHeaders,
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  clampByteRange,
  type ClientCapabilities,
  formatByteRangeHeader,
  formatContentRangeHeader,
  HOST_API_VERSION,
  type HostCapabilities,
  parseByteRangeHeader,
  parseContentRangeHeader,
  parseOriginalRangeHeaders,
  parseSnapshotResponseHeaders,
  PRISM_HEADERS,
  SNAPSHOT_FORMAT_VERSION,
} from '#protocol';
import { describe, expect, it } from 'vitest';

function makeHostCapabilities(overrides: Partial<HostCapabilities> = {}): HostCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    catalogEpoch: 'epoch-1',
    catalogMigrations: ['0001_init'],
    changeFormats: [CHANGE_FORMAT_VERSION],
    hostRole: 'read-only',
    libraryId: 'lib-1',
    noteFormats: [],
    prismVersion: '0.21.0',
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
    ...overrides,
  };
}

function makeClientCapabilities(overrides: Partial<ClientCapabilities> = {}): ClientCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    changeFormats: [CHANGE_FORMAT_VERSION],
    noteFormats: [],
    prismVersion: '0.21.0',
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
    ...overrides,
  };
}

describe('version compatibility negotiation', () => {
  it('picks the highest shared version across API, snapshot, changes, and optional notes', () => {
    const result = checkVersionCompatibility(
      makeClientCapabilities({
        apiVersions: [1, 2],
        changeFormats: [1, 2],
        noteFormats: [1, 2],
        snapshotFormats: [1, 2],
      }),
      makeHostCapabilities({
        apiVersions: [2, 3],
        changeFormats: [1, 2],
        noteFormats: [1],
        snapshotFormats: [2],
      }),
    );

    expect(result).toEqual({
      apiVersion: 2,
      changeFormat: 2,
      kind: 'compatible',
      noteFormat: 1,
      snapshotFormat: 2,
    });
  });

  it('tells the user to update the client when the host is newer', () => {
    const result = checkVersionCompatibility(
      makeClientCapabilities({ apiVersions: [1] }),
      makeHostCapabilities({ apiVersions: [2, 3] }),
    );

    expect(result.kind).toBe('update-client');
    if (result.kind !== 'update-client') {
      return;
    }
    expect(result.mismatch).toBe('api');
    expect(result.reason).toContain('Update Prism.');
  });

  it('tells the user to update the host when the client is newer', () => {
    const result = checkVersionCompatibility(
      makeClientCapabilities({ snapshotFormats: [3] }),
      makeHostCapabilities({ snapshotFormats: [1, 2] }),
    );

    expect(result.kind).toBe('update-host');
    if (result.kind !== 'update-host') {
      return;
    }
    expect(result.mismatch).toBe('snapshot');
    expect(result.reason).toContain('Update Prism Host.');
  });

  it('reports incompatible when version ranges overlap without sharing a version', () => {
    const result = checkVersionCompatibility(
      makeClientCapabilities({ changeFormats: [1, 3] }),
      makeHostCapabilities({ changeFormats: [2] }),
    );

    expect(result).toMatchObject({
      kind: 'incompatible',
      mismatch: 'changes',
    });
  });
});

describe('resumable range and snapshot headers', () => {
  it('parses, formats, and clamps HTTP byte ranges', () => {
    expect(formatByteRangeHeader({ start: 1024 })).toBe('bytes=1024-');
    expect(formatByteRangeHeader({ end: 2047, start: 1024 })).toBe('bytes=1024-2047');

    expect(parseByteRangeHeader('bytes=1024-')).toEqual({ start: 1024 });
    expect(parseByteRangeHeader('bytes=1024-2047')).toEqual({ end: 2047, start: 1024 });
    expect(parseByteRangeHeader('bytes=200-100')).toBeNull();
    expect(parseByteRangeHeader('bytes=-500')).toBeNull();

    expect(clampByteRange({ end: 5000, start: 1000 }, 2048)).toEqual({
      end: 2047,
      kind: 'ok',
      start: 1000,
    });
    expect(clampByteRange({ start: 2048 }, 2048)).toEqual({ kind: 'unsatisfiable' });

    const contentRange = formatContentRangeHeader({ end: 2047, start: 1000, total: 2048 });
    expect(contentRange).toBe('bytes 1000-2047/2048');
    expect(parseContentRangeHeader(contentRange)).toEqual({
      end: 2047,
      start: 1000,
      total: 2048,
    });
  });

  it('builds and parses snapshot and original resumable headers', () => {
    const snapReqHeaders = buildSnapshotDownloadHeaders({
      expectedEpoch: 'epoch-1',
      expectedSha256: 'abc123',
      range: { start: 4096 },
    });
    expect(snapReqHeaders).toEqual({
      'if-match': '"abc123"',
      range: 'bytes=4096-',
      [PRISM_HEADERS.catalogEpoch]: 'epoch-1',
    });

    const parsedSnap = parseSnapshotResponseHeaders({
      'content-range': 'bytes 4096-8191/16384',
      [PRISM_HEADERS.catalogEpoch]: 'epoch-1',
      [PRISM_HEADERS.changeNumber]: '99',
      [PRISM_HEADERS.snapshotFormat]: '1',
      [PRISM_HEADERS.snapshotSha256]: 'abc123',
    });
    expect(parsedSnap).toEqual({
      catalogEpoch: 'epoch-1',
      changeNumber: 99,
      contentRange: { end: 8191, start: 4096, total: 16_384 },
      formatVersion: 1,
      sha256: 'abc123',
    });

    const origHeaders = buildOriginalRangeHeaders({
      expectedModifiedMs: 1_700_000_000_123.5,
      expectedSize: 10_485_760,
      range: { end: 65_535, start: 0 },
    });
    expect(parseOriginalRangeHeaders(origHeaders)).toEqual({
      expectedModifiedMs: 1_700_000_000_123.5,
      expectedSize: 10_485_760,
      range: { end: 65_535, start: 0 },
    });
  });
});
