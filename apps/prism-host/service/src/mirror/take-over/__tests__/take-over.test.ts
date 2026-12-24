import { loadOrCreateHostIdentity } from '#auth/identity';
import { type FakeFile, FakePrimary, owner } from '#mirror/__tests__/fake-primary';
import {
  makeTestMirror,
  makeTestPuller,
  MIRROR_KEY,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import type { Mirror } from '#mirror/mirror';
import { signOwnersHandoverRecord } from '#operations/__tests__/test-operations';
import { appendOperation } from '#operations/operation-log';
import { updateHostRole } from '#repositories/host-identity';
import { findMirrorSource, saveMirrorSource } from '#repositories/mirror-source';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { findOldestOperationSequence } from '#repositories/operations';
import { expect, onTestFinished, test, vi } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };

/** A mirror whose primary has one photo and stopped, naming `hostKey` as the next primary. */
async function makeMirrorOfStoppedPrimary(hostKey: string) {
  const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
  loadOrCreateHostIdentity(mirror.db);
  updateHostRole(mirror.db, 'mirror');
  saveMirrorSource(mirror.db, { hostKey: primary.peerFingerprint, origin: 'https://127.0.0.1:1' });
  primary.addFile('beach.jpg', BEACH);
  const [first] = primary.records;
  if (first) {
    const { logEnd } = primary;
    primary.records.push(
      signOwnersHandoverRecord({ continuesAfter: logEnd, hostKey, owner, previous: first }),
    );
  }
  return { mirror, primary };
}

const roleOf = (mirror: Mirror) => loadOrCreateHostIdentity(mirror.db).role;

test('takes over once it has every file, and carries on the primary’s log', async () => {
  const { mirror, primary } = await makeMirrorOfStoppedPrimary(MIRROR_KEY);
  // Left from when this host was the primary before.
  appendOperation(mirror.db, {
    change: { kind: 'add-folder', path: 'Old' },
    recordedAtMs: 0,
    source: 'prism',
    writer: { epoch: 1, primaryNumber: 1 },
  });
  primary.failingPaths.set('beach.jpg', 503);
  const onBecamePrimary = vi.fn<() => void>();
  const puller = makeTestPuller(mirror, primary, onBecamePrimary);
  onTestFinished(() => puller.close());
  await puller.underWay;
  expect(roleOf(mirror)).toBe('mirror');
  expect(onBecamePrimary).not.toHaveBeenCalled();

  primary.failingPaths.clear();
  puller.checkAgain();
  await puller.underWay;
  expect(puller.problem).toBeNull();
  expect(onBecamePrimary).toHaveBeenCalledOnce();
  expect(roleOf(mirror)).toBe('primary');
  expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
  expect(findOperationLogHead(mirror.db)).toEqual({
    keptBytes: 0,
    lastHash: primary.logEnd?.hash,
    lastSequence: 1,
  });
  expect(findOldestOperationSequence(mirror.db)).toBeNull();
  expect(findMirrorSource(mirror.db)).toBeNull();
});

test('stays a mirror when the primary moved to another host', async () => {
  const { mirror, primary } = await makeMirrorOfStoppedPrimary(`sha256:${'c'.repeat(64)}`);
  const puller = makeTestPuller(mirror, primary);
  onTestFinished(() => puller.close());
  await puller.underWay;
  expect(puller.problem).toEqual({ kind: 'not-the-primary' });
  expect(roleOf(mirror)).toBe('mirror');
});
