import { checkNoteSequence } from '#merge';
import { describe, expect, it } from 'vitest';

describe('checkNoteSequence', () => {
  it.each([
    { expected: { kind: 'next' }, lastAppliedSequence: 0, sequence: 1 },
    { expected: { kind: 'next' }, lastAppliedSequence: 41, sequence: 42 },
    { expected: { kind: 'already-applied' }, lastAppliedSequence: 42, sequence: 42 },
    { expected: { kind: 'already-applied' }, lastAppliedSequence: 42, sequence: 7 },
    {
      expected: { kind: 'waiting-for-earlier', missingFrom: 43 },
      lastAppliedSequence: 42,
      sequence: 45,
    },
    {
      expected: { kind: 'waiting-for-earlier', missingFrom: 1 },
      lastAppliedSequence: 0,
      sequence: 2,
    },
  ])('note $sequence after $lastAppliedSequence applied: $expected.kind', (row) => {
    expect(
      checkNoteSequence({ lastAppliedSequence: row.lastAppliedSequence, sequence: row.sequence }),
    ).toEqual(row.expected);
  });

  it('applies a note resent after a dropped connection only once', () => {
    const sent = [1, 2, 2, 3, 1, 3, 4];
    const applied: number[] = [];
    let lastAppliedSequence = 0;
    for (const sequence of sent) {
      if (checkNoteSequence({ lastAppliedSequence, sequence }).kind === 'next') {
        applied.push(sequence);
        lastAppliedSequence = sequence;
      }
    }

    expect(applied).toEqual([1, 2, 3, 4]);
  });
});
