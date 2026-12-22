import {
  expectSameBytes,
  hashOfBytes,
  makeBytes,
  makeTempFolder,
  streamOf,
} from '#notes/uploads/__tests__/upload-temp';
import { UploadStaging } from '#notes/uploads/upload-staging';
import { readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SIZE = 300_000;
const HOUR_MS = 60 * 60 * 1000;

/** A photo's bytes and the name devices upload it under. */
function makePhoto(seed = 1) {
  const bytes = makeBytes(SIZE, seed);
  return { bytes, upload: { contentHash: hashOfBytes(bytes), sizeBytes: SIZE } };
}

/** Staging in a fresh temp folder, keeping no space free so tests don't depend on the disk. */
async function makeStaging(options: { nowMs?: () => number; minimumFreeBytes?: number } = {}) {
  const folder = path.join(await makeTempFolder(), '.prism-uploads');
  return new UploadStaging({ folder, minimumFreeBytes: 0, ...options });
}

describe('UploadStaging', () => {
  it('resumes an upload cut off midway, and checks its hash once complete', async () => {
    const staging = await makeStaging();
    const { bytes, upload } = makePhoto();
    await expect(
      staging.receive(upload, {
        body: streamOf(bytes, { chunkSize: 50_000, failAfterChunks: 2 }),
        offset: 0,
      }),
    ).rejects.toThrow('The connection dropped.');
    expect(await staging.state(upload)).toEqual({ kind: 'receiving', receivedBytes: 100_000 });

    const rest = await staging.receive(upload, {
      body: streamOf(bytes.subarray(100_000)),
      offset: 100_000,
    });
    expect(rest).toEqual({ kind: 'verified' });
    const staged = await staging.verifiedFile(upload);
    expectSameBytes(staged ? await readFile(staged.file) : null, bytes);
  });

  it('resumes after a restart, working the hash out again from what arrived', async () => {
    const first = await makeStaging();
    const { bytes, upload } = makePhoto();
    await first.receive(upload, { body: streamOf(bytes.subarray(0, 120_000)), offset: 0 });

    const afterRestart = new UploadStaging({ folder: first.folder, minimumFreeBytes: 0 });
    expect(await afterRestart.state(upload)).toEqual({ kind: 'receiving', receivedBytes: 120_000 });
    const rest = await afterRestart.receive(upload, {
      body: streamOf(bytes.subarray(120_000)),
      offset: 120_000,
    });
    expect(rest).toEqual({ kind: 'verified' });
  });

  it('sends a second device on from where the first one got to', async () => {
    const staging = await makeStaging();
    const { bytes, upload } = makePhoto();
    await staging.receive(upload, { body: streamOf(bytes.subarray(0, 64_000)), offset: 0 });
    // The second device starts the same file from the beginning.
    const second = await staging.receive(upload, { body: streamOf(bytes), offset: 0 });
    expect(second).toEqual({ kind: 'wrong-offset', receivedBytes: 64_000 });
    const resumed = await staging.receive(upload, {
      body: streamOf(bytes.subarray(64_000)),
      offset: 64_000,
    });
    expect(resumed).toEqual({ kind: 'verified' });
    // A device arriving after it is complete hears so, whatever it sends.
    expect(await staging.receive(upload, { body: streamOf(bytes), offset: 0 })).toEqual({
      kind: 'verified',
    });
  });

  it('drops a complete upload whose bytes do not match its hash', async () => {
    const staging = await makeStaging();
    const { upload } = makePhoto(1);
    const otherBytes = makeBytes(SIZE, 2);
    expect(await staging.receive(upload, { body: streamOf(otherBytes), offset: 0 })).toEqual({
      kind: 'wrong-hash',
    });
    expect(await staging.state(upload)).toEqual({ kind: 'receiving', receivedBytes: 0 });
    expect(await staging.verifiedFile(upload)).toBeNull();
  });

  it('refuses bytes past the upload’s size', async () => {
    const staging = await makeStaging();
    const { bytes, upload } = makePhoto();
    const longer = Buffer.concat([bytes, Buffer.from('extra')]);
    expect(await staging.receive(upload, { body: streamOf(longer), offset: 0 })).toMatchObject({
      kind: 'too-many-bytes',
    });
  });

  it('refuses an upload the disk has no room for, keeping nothing', async () => {
    const staging = await makeStaging({ minimumFreeBytes: Number.MAX_SAFE_INTEGER - SIZE });
    const { bytes, upload } = makePhoto();
    expect(await staging.receive(upload, { body: streamOf(bytes), offset: 0 })).toMatchObject({
      kind: 'low-on-space',
    });
    expect(await staging.state(upload)).toEqual({ kind: 'receiving', receivedBytes: 0 });
  });

  it('removes partial uploads left a day, complete ones left a week, and anything else', async () => {
    let nowMs = Date.now();
    const staging = await makeStaging({ nowMs: () => nowMs });
    const partial = makePhoto(1);
    const complete = makePhoto(2);
    await staging.receive(partial.upload, {
      body: streamOf(partial.bytes.subarray(0, 1000)),
      offset: 0,
    });
    await staging.receive(complete.upload, { body: streamOf(complete.bytes), offset: 0 });
    await writeFile(path.join(staging.folder, 'left-by-something-else.tmp'), 'x');
    expect(await staging.removeStale()).toBe(1);

    nowMs += 25 * HOUR_MS;
    expect(await staging.removeStale()).toBe(1);
    expect(await staging.state(partial.upload)).toEqual({ kind: 'receiving', receivedBytes: 0 });
    expect(await staging.state(complete.upload)).toEqual({ kind: 'verified' });

    // The age counts from the file's last write.
    const completeFile = (await staging.verifiedFile(complete.upload))?.file ?? '';
    const writtenAt = new Date(nowMs - 8 * 24 * HOUR_MS);
    await utimes(completeFile, writtenAt, writtenAt);
    expect(await staging.removeStale()).toBe(1);
    expect(await readdir(staging.folder)).toEqual([]);
  });
});
