import { startLoopbackHost } from '#photos/host-worker/__tests__/loopback-host';
import { makeTestEntry, testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { downloadSnapshot } from '#photos/host-worker/snapshot-download';
import { Http2SyncClient } from '@prism/sync';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

describe('host-worker resumable snapshot download', () => {
  it('resumes interrupted snapshot downloads with HTTP Range and restarts cleanly on 412', async () => {
    const dir = await testTempDirectory('prism-host-resume-');
    const host = await startLoopbackHost(dir);
    onTestFinished(() => host.close());

    host.catalog.write({
      entries: Array.from({ length: 40 }, (_unused, index) =>
        makeTestEntry(`Photo_${index}.jpg`, 'image', String(100 + index)),
      ),
      kind: 'list',
    });
    await host.catalog.committed();
    const meta = await host.rebuildSnapshot();

    const client = await Http2SyncClient.connect({
      clientIdentity: host.clientIdentity,
      mode: { expectedHostFingerprint: host.hostIdentity.fingerprint, kind: 'pinned' },
      origin: `https://127.0.0.1:${host.port}`,
    });
    onTestFinished(() => client.close());

    // Pre-seed the first half of the compressed snapshot beside the target catalog file.
    const targetCatalog = path.join(dir, 'resumed.db');
    const fullSnapshot = await readFile(path.join(dir, 'host-snapshot.db.zst'));
    const partialLength = Math.floor(fullSnapshot.byteLength / 2);
    await writeFile(
      path.join(dir, '.resumed.db.snapshot.part.zst'),
      fullSnapshot.subarray(0, partialLength),
    );
    await writeFile(
      path.join(dir, '.resumed.db.snapshot.part.json'),
      JSON.stringify({
        catalogEpoch: meta.catalogEpoch,
        changeNumber: meta.changeNumber,
        compressedBytes: meta.compressedBytes,
        sha256: meta.sha256,
      }),
    );

    const downloaded = await downloadSnapshot({ catalogFile: targetCatalog, client });
    expect(host.snapshotRequests[0]?.range).toBe(`bytes=${partialLength}-`);
    expect(await readFile(downloaded.snapshotFile)).toEqual(fullSnapshot);
    await downloaded.cleanup();

    // If the partial file carries an older SHA-256 and the host responds with 412, it resets cleanly.
    host.catalog.write({ entries: [makeTestEntry('Extra.jpg', 'image', '999')], kind: 'list' });
    await host.catalog.committed();
    const freshMeta = await host.rebuildSnapshot();
    await writeFile(path.join(dir, '.resumed.db.snapshot.part.zst'), Buffer.from('stale'));
    await writeFile(
      path.join(dir, '.resumed.db.snapshot.part.json'),
      JSON.stringify({
        catalogEpoch: freshMeta.catalogEpoch,
        changeNumber: freshMeta.changeNumber,
        compressedBytes: freshMeta.compressedBytes,
        sha256: '0'.repeat(64),
      }),
    );

    const freshDownload = await downloadSnapshot({ catalogFile: targetCatalog, client });
    expect(freshDownload.metadata.sha256).toBe(freshMeta.sha256);
    await freshDownload.cleanup();
  });
});
