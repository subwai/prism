import { advanceStepChain, type StepChain } from '#hooks/use-browsing';
import { expect, test } from 'vitest';

test('steps taken before the last one shows go on from it', () => {
  let chain: StepChain | null = null;
  const first = advanceStepChain(chain, { count: 4, offset: 1, shownIndex: 0 });
  expect(first?.next).toBe(1);
  chain = first?.chain ?? null;

  // Still showing index 0 when the second step arrives.
  const second = advanceStepChain(chain, { count: 4, offset: 1, shownIndex: 0 });
  expect(second?.next).toBe(2);
});

test('a step goes on from the last one even while an earlier one is showing', () => {
  let chain: StepChain | null = null;
  const first = advanceStepChain(chain, { count: 4, offset: 1, shownIndex: 0 });
  chain = first?.chain ?? null;
  const second = advanceStepChain(chain, { count: 4, offset: 1, shownIndex: 0 });
  chain = second?.chain ?? null;
  expect(second?.next).toBe(2);

  // The first step shows (index 1), but not yet the second (index 2).
  const third = advanceStepChain(chain, { count: 4, offset: 1, shownIndex: 1 });
  expect(third?.next).toBe(3);
});

test('starts a fresh chain once the shown photo catches up or moves elsewhere, and respects bounds', () => {
  const first = advanceStepChain(null, { count: 4, offset: 1, shownIndex: 0 });
  expect(first?.next).toBe(1);

  // Caught up to `to`: starts from the new shown index.
  const afterCatchUp = advanceStepChain(first?.chain ?? null, {
    count: 4,
    offset: 1,
    shownIndex: 1,
  });
  expect(afterCatchUp?.next).toBe(2);

  // Stopped at bounds unless wrapping.
  expect(advanceStepChain(null, { count: 4, offset: -1, shownIndex: 0 })).toBeNull();
  expect(advanceStepChain(null, { count: 4, offset: -1, shownIndex: 0, wrap: true })?.next).toBe(3);
  expect(advanceStepChain(null, { count: 4, offset: 1, shownIndex: 3, wrap: true })?.next).toBe(0);
});
