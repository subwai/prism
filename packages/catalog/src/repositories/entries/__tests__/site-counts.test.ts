import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import {
  countAtLeast,
  entriesBySiteCount,
  entriesWithAtLeast,
} from '#repositories/entries/site-counts';
import { SITE_COUNTS } from '@prism/shared';
import { expect, onTestFinished, test, vi } from 'vitest';

/** The query plans of what `read` asks, one line of SQLite's plan each. */
function plansOf(read: (db: ReturnType<typeof catalogDatabase>) => void) {
  const database = openIndexToWrite(':memory:');
  onTestFinished(() => database.close());
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    // Opening the catalog prepares statements of its own, which name no index.
    if (!text.includes('INDEXED BY')) {
      return prepare(text);
    }
    const parameters = (text.match(/\?/gu) ?? []).map(() => 1);
    const plan = prepare(`EXPLAIN QUERY PLAN ${text}`).all(...parameters);
    plans.push(plan.map((row) => String(row.detail)).join('\n'));
    return prepare(text);
  });
  read(catalogDatabase(database));
  return plans;
}

const INDEXES = {
  approval: 'entries_approval_percent',
  likes: 'entries_like_count',
  likesPerView: 'entries_likes_per_view',
  views: 'entries_view_count',
};

test.each(SITE_COUNTS)(
  'a whole library’s files with %s are read through their own index',
  (count) => {
    const library = { directoryId: '.', recursive: true };
    const plans = plansOf((db) => {
      entriesWithAtLeast(db, 1, library, { count, minimum: 10 });
      countAtLeast(db, 1, library, { count, minimums: [10, 100] });
      entriesBySiteCount(db, 1, library, count);
    });
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      // Only the few files that have the count are read, never the whole library.
      expect(plan).toMatch(
        new RegExp(
          `SEARCH entries USING (?:COVERING )?INDEX ${INDEXES[count]} \\(library=\\?`,
          'u',
        ),
      );
    }
  },
);

test('a folder’s files with at least some likes are read through the folder’s entries', () => {
  const plans = plansOf((db) => {
    entriesWithAtLeast(
      db,
      1,
      { directoryId: 'Trips', recursive: false },
      { count: 'likes', minimum: 10 },
    );
  });
  expect(plans.join('\n')).toMatch(/SEARCH entries USING INDEX entries_parent \(parent=\?/u);
});
