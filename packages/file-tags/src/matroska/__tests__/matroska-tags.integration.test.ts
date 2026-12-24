import type { TagChanges } from '#tags';
import { writeVideoTags } from '#video-tags';
import { copyOfFixture, ffmpegTags, playbackTest, verifyPlayback } from '../../__tests__/files.ts';
import { expect } from 'vitest';

playbackTest(
  'the test clip keeps its frames, still plays, and shows players its rating, keywords and site counts',
  async () => {
    const file = await copyOfFixture('clip.webm');
    const frames = await verifyPlayback(file);
    const siteCounts = {
      approvalPercent: 87.5,
      countedAt: new Date('2026-12-05T14:03:00Z'),
      likeCount: 340,
      viewCount: 51_000,
    };
    const shownCounts = {
      SITE_APPROVAL_PERCENT: '87.5',
      SITE_COUNTED_AT: '2026-12-05 14:03:00',
      SITE_LIKE_COUNT: '340',
      SITE_VIEW_COUNT: '51000',
    };
    const writes: [TagChanges, Record<string, string>][] = [
      [{ rating: 3 }, { RATING: '3' }],
      [
        { rating: 5, source: 'site' },
        { RATING: '5', RATING_SOURCE: 'site' },
      ],
      [{ siteCounts }, { RATING: '5', RATING_SOURCE: 'site', ...shownCounts }],
      [
        // Of several SimpleTags with one name, ffmpeg shows only the last.
        { keywords: ['beach', 'été', '海, 砂'], rating: null },
        { KEYWORDS: '海, 砂', ...shownCounts },
      ],
      [{ keywords: [], siteCounts: null }, {}],
    ];
    for (const [changes, shown] of writes) {
      await writeVideoTags(file, changes);
      const [afterFrames, probed] = await Promise.all([verifyPlayback(file), ffmpegTags(file)]);
      expect(afterFrames).toEqual(frames);
      const tags = Object.entries(probed);
      const ours = tags.filter(([name]) => /^(?:RATING|SITE_|KEYWORDS)/u.test(name));
      expect(Object.fromEntries(ours)).toEqual(shown);
    }
  },
);
