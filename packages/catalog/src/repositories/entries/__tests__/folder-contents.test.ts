import { catalogDatabase } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import {
  contentsOf,
  everyFolder,
  foldersAt,
  foldersIn,
  mediaIn,
  subfoldersOf,
} from '#repositories/entries/folder-contents';
import { tilesAt } from '#repositories/entries/folder-summaries';
import { expect, onTestFinished, test, vi } from 'vitest';

test("a folder's own entries are found through the index by parent, never by reading the library", () => {
  const database = openIndexToWrite(':memory:');
  onTestFinished(() => database.close());
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    plans.push(
      prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all()
        .map((row) => String(row.detail))
        .join('\n'),
    );
    return prepare(text);
  });
  const db = catalogDatabase(database);
  subfoldersOf(db, 1, 'Trips');
  foldersIn(db, 1, 'Trips');
  contentsOf(db, 1, 'Trips');
  mediaIn(db, 1, 'Trips', 4);
  expect(plans.length).toBeGreaterThanOrEqual(4);
  for (const plan of plans) {
    // Any other index of the library reads every one of its entries to find the folder's.
    expect(plan).toMatch(/USING (?:COVERING )?INDEX entries_parent \(parent=\?/u);
    expect(plan).toMatch(
      /SEARCH folders USING COVERING INDEX folders_path \(library=\? AND path=\?\)/u,
    );
  }
});

test("whether each folder was read is one search of the read folders' key, in the folders' query", () => {
  const database = openIndexToWrite(':memory:');
  onTestFinished(() => database.close());
  const plans: string[] = [];
  const prepare = database.prepare.bind(database);
  vi.spyOn(database, 'prepare').mockImplementation((text) => {
    plans.push(
      prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all()
        .map((row) => String(row.detail))
        .join('\n'),
    );
    return prepare(text);
  });
  const db = catalogDatabase(database);
  foldersIn(db, 1, 'Trips');
  foldersAt(db, 1, ['Trips/Beach']);
  everyFolder(db, 1);
  tilesAt(db, 1, ['Trips']);
  const reads = plans.filter((plan) => plan.includes('indexed_folders'));
  expect(reads.length).toBeGreaterThanOrEqual(4);
  for (const plan of reads) {
    // Its key, as the table is kept in key order with no other index.
    expect(plan).toMatch(
      /SEARCH indexed_folders USING PRIMARY KEY \(library=\? AND directory_id=\?\)/u,
    );
  }
});
