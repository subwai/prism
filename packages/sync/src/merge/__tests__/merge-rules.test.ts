import type { ClockStamp } from '#clock';
import { checkTrashPlan, chooseFreeName, decideEdit } from '#merge';
import { type FileIdentity, hashTrashPlan, type NoteEdit } from '#notes';
import { describe, expect, it } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOON = Date.UTC(2026, 11, 10, 12);

function stamp(deviceId: string, wallTimeMs: number, counter = 0): ClockStamp {
  return { clock: { counter, wallTimeMs }, deviceId };
}

describe('decideEdit', () => {
  it.each([
    {
      edit: stamp('laptop', NOON),
      expected: 'apply',
      lastApplied: null,
      name: 'a first edit applies',
    },
    {
      edit: stamp('laptop', NOON),
      expected: 'apply',
      lastApplied: stamp('desktop', NOON - 1000),
      name: 'a later edit wins',
    },
    {
      edit: stamp('laptop', NOON),
      expected: 'superseded',
      lastApplied: stamp('desktop', NOON + 1000),
      name: 'an earlier edit loses to the one already applied',
    },
    {
      edit: stamp('laptop', NOON, 4),
      expected: 'apply',
      lastApplied: stamp('desktop', NOON, 3),
      name: 'the counter decides at the same wall time',
    },
    {
      edit: stamp('laptop', NOON),
      expected: 'apply',
      lastApplied: stamp('desktop', NOON),
      name: 'at the same time, "laptop" wins over "desktop" by device ID',
    },
    {
      edit: stamp('laptop', NOON),
      expected: 'superseded',
      lastApplied: stamp('mac', NOON),
      name: 'at the same time, "laptop" loses to "mac" by device ID',
    },
    {
      edit: stamp('laptop', NOON - 30 * DAY_MS),
      expected: 'superseded',
      lastApplied: stamp('desktop', NOON),
      name: 'a late note from a laptop away for a month loses to a newer edit',
    },
    {
      edit: stamp('laptop', NOON),
      expected: 'superseded',
      lastApplied: stamp('laptop', NOON),
      name: 'the very edit already applied changes nothing again',
    },
  ])('$name', ({ edit, expected, lastApplied }) => {
    const result = decideEdit({ edit, isInTrash: false, lastApplied });

    expect(result.kind).toBe(expected);
    if (result.kind === 'superseded') {
      expect(result.laterEdit).toEqual(lastApplied);
    }
  });

  it('keeps an edit to something in the Trash, so Put Back restores it with the edit', () => {
    expect(decideEdit({ edit: stamp('laptop', NOON), isInTrash: true, lastApplied: null })).toEqual(
      { kind: 'apply-in-trash' },
    );
  });

  it('still lets a later edit win over an earlier one in the Trash', () => {
    const result = decideEdit({
      edit: stamp('laptop', NOON - 1),
      isInTrash: true,
      lastApplied: stamp('desktop', NOON),
    });

    expect(result.kind).toBe('superseded');
  });

  it('reaches the same rating whatever order the notes arrive in', () => {
    const ratings = [
      { rating: 2, stamp: stamp('desktop', NOON) },
      { rating: 5, stamp: stamp('laptop', NOON + 10) },
      { rating: 1, stamp: stamp('mac', NOON + 10) },
      { rating: 3, stamp: stamp('laptop', NOON - DAY_MS) },
    ];

    const results = permutations(ratings).map((order) => applyRatings(order));

    expect(new Set(results.map((result) => result.rating))).toEqual(new Set([1]));
  });

  it('merges keywords one by one, so another keyword is untouched', () => {
    const keywordState = new Map<string, { lastApplied: ClockStamp; present: boolean }>();
    const notes = [
      { action: 'add', keyword: 'beach', stamp: stamp('desktop', NOON) },
      { action: 'add', keyword: 'sunset', stamp: stamp('desktop', NOON + 1) },
      { action: 'remove', keyword: 'beach', stamp: stamp('laptop', NOON + 5) },
      // Late: made before the removal above, so it loses.
      { action: 'add', keyword: 'beach', stamp: stamp('mac', NOON + 2) },
    ] as const;

    for (const note of notes) {
      const current = keywordState.get(note.keyword);
      const decision = decideEdit({
        edit: note.stamp,
        isInTrash: false,
        lastApplied: current?.lastApplied ?? null,
      });
      if (decision.kind === 'apply') {
        keywordState.set(note.keyword, { lastApplied: note.stamp, present: note.action === 'add' });
      }
    }

    expect(keywordState.get('beach')?.present).toBe(false);
    expect(keywordState.get('sunset')?.present).toBe(true);
  });
});

describe('chooseFreeName', () => {
  it.each([
    { desired: 'IMG_0001.jpg', expected: 'IMG_0001.jpg', taken: [] },
    { desired: 'IMG_0001.jpg', expected: 'IMG_0001 (2).jpg', taken: ['img_0001.jpg'] },
    {
      desired: 'IMG_0001.jpg',
      expected: 'IMG_0001 (3).jpg',
      taken: ['img_0001.jpg', 'img_0001 (2).jpg'],
    },
    { desired: 'Beach', expected: 'Beach (2)', taken: ['beach'] },
    { desired: '.hidden', expected: '.hidden (2)', taken: ['.hidden'] },
    { desired: 'clip.tar.gz', expected: 'clip.tar (2).gz', taken: ['clip.tar.gz'] },
  ])('$desired with $taken taken → $expected', ({ desired, expected, taken }) => {
    const takenKeys = new Set(taken);
    const isNameTaken = (name: string) => takenKeys.has(name.normalize('NFC').toLowerCase());

    expect(chooseFreeName({ desiredName: desired, isNameTaken })).toBe(expected);
  });

  it('gives up rather than looping forever when every name is taken', () => {
    expect(() => chooseFreeName({ desiredName: 'a.jpg', isNameTaken: () => true })).toThrow(
      /No free name/u,
    );
  });
});

describe('checkTrashPlan', () => {
  const planned = ['2019/a.jpg', '2019/b.jpg', '2019/c.jpg'];
  const trash = trashNote(planned);

  it('matches when the scope expands to the same paths in another order', () => {
    expect(checkTrashPlan({ expandedPaths: planned.toReversed(), trash })).toEqual({
      kind: 'matches',
    });
  });

  it('sets the note aside when the scope now covers other files', () => {
    const expandedPaths = ['2019/a.jpg', '2019/c.jpg', '2019/new.jpg'];

    expect(checkTrashPlan({ expandedPaths, trash })).toEqual({
      kind: 'set-aside',
      missingNow: { count: 1, examples: ['2019/b.jpg'] },
      newSincePlan: { count: 1, examples: ['2019/new.jpg'] },
    });
  });

  it('lists at most 20 differing paths by name, and counts the rest', () => {
    const expandedPaths = [
      ...planned,
      ...Array.from({ length: 50 }, (_value, index) => `x/${index}`),
    ];

    const result = checkTrashPlan({ expandedPaths, trash });

    expect(result.kind).toBe('set-aside');
    if (result.kind === 'set-aside') {
      expect(result.newSincePlan.count).toBe(50);
      expect(result.newSincePlan.examples).toHaveLength(20);
      expect(result.missingNow.count).toBe(0);
    }
  });
});

interface RatingNote {
  rating: number;
  stamp: ClockStamp;
}

/** Applies rating notes in the given order, as the primary would, and returns the result. */
function applyRatings(notes: readonly RatingNote[]): {
  lastApplied: ClockStamp | null;
  rating: number | null;
} {
  let state: { lastApplied: ClockStamp | null; rating: number | null } = {
    lastApplied: null,
    rating: null,
  };
  for (const note of notes) {
    const decision = decideEdit({
      edit: note.stamp,
      isInTrash: false,
      lastApplied: state.lastApplied,
    });
    if (decision.kind === 'apply') {
      state = { lastApplied: note.stamp, rating: note.rating };
    }
  }
  return state;
}

function permutations<Item>(items: readonly Item[]): Item[][] {
  if (items.length <= 1) {
    return [[...items]];
  }
  const orders: Item[][] = [];
  for (const [index, item] of items.entries()) {
    const rest = items.filter((_other, otherIndex) => otherIndex !== index);
    for (const order of permutations(rest)) {
      order.unshift(item);
      orders.push(order);
    }
  }
  return orders;
}

function seenFile(): FileIdentity {
  return {
    afterOwnNote: null,
    contentFingerprint: 'sha256:00112233445566778899aabbccddeeff',
    fileIdHint: null,
    modifiedTimeMs: NOON,
    path: '2019/Beach/IMG_0412.jpg',
    sizeBytes: 4_812_334,
  };
}

function trashNote(paths: readonly string[]): Extract<NoteEdit, { kind: 'trash' }> {
  return {
    kind: 'trash',
    planHash: hashTrashPlan(paths),
    plannedEntries: paths.map((path) => ({ ...seenFile(), path })),
    scope: {
      decisions: {},
      defaults: { conflict: 'keep', empty: 'trash', inside: 'keep', leftover: 'keep' },
      depth: 'deep',
      filter: {},
      folderPath: '2019',
      search: '',
    },
  };
}
