import type { TagChanges } from '#tags';
import { writeVideoTags } from '#video-tags';
import { copyOfFixture, playbackTest, verifyPlayback } from '../../__tests__/files.ts';
import { expect } from 'vitest';

playbackTest(
  'the test clip keeps its frames, and still plays, through every kind of write',
  async () => {
    const file = await copyOfFixture('clip.mp4');
    const frames = await verifyPlayback(file);
    const writes: TagChanges[] = [
      { rating: 4 },
      { rating: null },
      { rating: 2, source: 'site' },
      { keywords: ['Beach', 'Summer'] },
      { siteCounts: { countedAt: new Date('2026-12-05T14:03:00Z'), likeCount: 12 } },
      { rating: 5, siteCounts: null },
    ];
    for (const changes of writes) {
      await writeVideoTags(file, changes);
      expect(await verifyPlayback(file)).toEqual(frames);
    }
  },
);
