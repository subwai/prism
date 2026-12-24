import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { HOST_CONTROL_PATHS } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { afterEach, describe, expect, test } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('control library-role routes', () => {
  test('makes the host the primary once after a library is chosen, and refuses mirror-only routes', async () => {
    const libraryRoot = makeTrackedTempDir(tempDirs);
    const harness = createFakeControlHarness({ allowedBrowseRoots: [libraryRoot] });
    try {
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ status: 409 });

      await harness.call({
        body: { path: libraryRoot },
        method: 'PUT',
        path: HOST_CONTROL_PATHS.libraryRoot,
      });
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ json: { hostRole: 'primary' }, status: 200 });
      expect(
        await harness.call({ method: 'POST', path: HOST_CONTROL_PATHS.libraryPrimary }),
      ).toMatchObject({ status: 409 });

      // Mirror-only endpoints return 409 on a non-mirror host.
      expect(
        await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.libraryMirror }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { throughSequence: 1 },
          method: 'POST',
          path: HOST_CONTROL_PATHS.libraryMirrorApproval,
        }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { primaryOrigin: 'https://127.0.0.1:1' },
          method: 'PUT',
          path: HOST_CONTROL_PATHS.libraryMirrorPrimaryAddress,
        }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          body: { code: 'ABCD-EFGH', location: '/photos', primaryOrigin: 'http://127.0.0.1:1' },
          method: 'POST',
          path: HOST_CONTROL_PATHS.libraryMirror,
        }),
      ).toMatchObject({ status: 400 });
    } finally {
      harness.close();
    }
  });
});
