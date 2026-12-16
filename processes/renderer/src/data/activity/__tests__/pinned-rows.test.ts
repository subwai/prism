import { pinnedRows } from '#data/activity/pinned-rows';
import type { PinnedOriginalsActivity } from '@prism/shared';
import { describe, expect, test } from 'vitest';

const PINNED: PinnedOriginalsActivity = {
  counts: { heldBytes: 2_000_000, heldFiles: 1, wantedBytes: 8_000_000, wantedFiles: 4 },
  folders: ['Trips'],
  phase: 'downloading',
  wait: null,
};

describe('the pinned originals row of the activity panel', () => {
  test('a folder library keeps no originals, so no row', () => {
    expect(pinnedRows(null, false)).toEqual([]);
  });

  test('says nothing is pinned, then counting, before it has counts', () => {
    expect(pinnedRows({ ...PINNED, counts: null, folders: [] }, false)).toEqual([
      {
        active: false,
        label: 'Originals on this Mac',
        note: '',
        progress: 0,
        value: 'No folders pinned',
      },
    ]);
    expect(pinnedRows({ ...PINNED, counts: null, phase: 'counting' }, false)[0]).toMatchObject({
      active: true,
      value: 'Counting',
    });
  });

  test('shows how much is here by size, and the files in its note', () => {
    expect(pinnedRows(PINNED, false)).toEqual([
      {
        active: true,
        label: 'Originals on this Mac',
        note: '1 of 4 files',
        progress: 0.25,
        value: 'Downloading · 2.0 MB of 8.0 MB',
      },
    ]);
    const kept = { heldBytes: 8_000_000, heldFiles: 4, wantedBytes: 8_000_000, wantedFiles: 4 };
    expect(pinnedRows({ ...PINNED, counts: kept, phase: 'idle' }, false)[0]).toMatchObject({
      active: false,
      progress: 1,
      value: 'All kept · 8.0 MB of 8.0 MB',
    });
  });

  test('says why downloads wait, dimmed', () => {
    expect(pinnedRows({ ...PINNED, wait: { kind: 'host-offline' } }, false)[0]).toMatchObject({
      active: false,
      value: 'Host offline · 2.0 MB of 8.0 MB',
    });
    const full = { kind: 'disk-nearly-full', minimumFreeBytes: 10_000_000_000 } as const;
    expect(pinnedRows({ ...PINNED, wait: full }, false)[0]).toMatchObject({
      value: 'Stopped: under 10.0 GB free · 2.0 MB of 8.0 MB',
    });
    expect(pinnedRows({ ...PINNED, phase: 'idle' }, true)[0]).toMatchObject({
      active: false,
      value: 'Paused · 2.0 MB of 8.0 MB',
    });
    expect(pinnedRows({ ...PINNED, phase: 'idle' }, false)[0]).toMatchObject({
      value: 'Waiting for the host · 2.0 MB of 8.0 MB',
    });
  });
});
