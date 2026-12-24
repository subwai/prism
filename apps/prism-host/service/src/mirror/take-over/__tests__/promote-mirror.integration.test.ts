import {
  newMirrorCode,
  readMirrorStatusOf,
  startHost,
  startOwnersHost,
  startPrimary,
} from '#mirror/__tests__/real-hosts';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { signOwnersPromotionRecord } from '#operations/__tests__/test-operations';
import { HOST_MANAGEMENT_PATHS } from '@prism/sync';
import { expect, test, vi } from 'vitest';

// Two real hosts, as only those can go away and come back at the same address.

const WAIT = { interval: 20, timeout: 15_000 };

test(
  'a mirror is promoted once its primary is gone, and the old primary stops when it is back',
  { timeout: 60_000 },
  async () => {
    const primary = await startPrimary();
    const mirror = await startOwnersHost(primary.owner);
    await mirror.client.requestJson({
      body: {
        code: await newMirrorCode(primary.client),
        folderName: 'Photos',
        location: await makeTestFolder(),
        primaryKey: primary.host.identity.spkiFingerprint,
        primaryOrigins: [primary.host.origin],
      },
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
    });
    await vi.waitFor(async () => {
      expect(await readMirrorStatusOf(mirror.client)).toMatchObject({
        caughtUpAtMs: expect.any(Number),
        missingFiles: 0,
        problem: null,
      });
    }, WAIT);
    const { lastApplied } = await readMirrorStatusOf(mirror.client);
    const promote = () =>
      mirror.client.requestJson({
        body: {
          record: signOwnersPromotionRecord({
            continuesAfter: lastApplied,
            hostKey: mirror.host.identity.spkiFingerprint,
            owner: primary.owner,
            previous: primary.record,
          }),
        },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.libraryPrimary,
      });
    await expect(promote()).rejects.toMatchObject({ status: 409 });

    const port = Number(new URL(primary.host.origin).port);
    await primary.client.close();
    await primary.host.close();
    await vi.waitFor(async () => {
      const { problem } = await readMirrorStatusOf(mirror.client);
      expect(problem?.isPrimaryUnreachable).toBe(true);
    }, WAIT);
    await promote();
    expect(mirror.host.identity.role).toBe('primary');
    expect(mirror.host.library?.primary?.tellingOldPrimary).toBeTruthy();

    const oldPrimary = await startHost(primary.dataDir, { port });
    await vi.waitFor(() => {
      expect(oldPrimary.identity.role).toBe('read-only');
      expect(oldPrimary.library?.primary).toBeNull();
    }, WAIT);
  },
);
