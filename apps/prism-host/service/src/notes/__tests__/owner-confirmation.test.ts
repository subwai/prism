import { checkOwnerGate, OWNER_CONFIRMATION_LIMIT } from '#notes/owner-confirmation';
import { expect, test } from 'vitest';

test('a note of more than 500 items waits for an owner, and an owner’s word settles it', () => {
  expect(OWNER_CONFIRMATION_LIMIT).toBe(500);
  expect(checkOwnerGate({ itemCount: 500, ownerDecision: null })).toEqual({ kind: 'go-ahead' });
  expect(checkOwnerGate({ itemCount: 501, ownerDecision: null })).toEqual({
    itemCount: 501,
    kind: 'waiting-for-owner',
  });
  expect(checkOwnerGate({ itemCount: 501, ownerDecision: 'apply' })).toEqual({ kind: 'go-ahead' });
  expect(checkOwnerGate({ itemCount: 3, ownerDecision: 'set-aside' })).toEqual({
    kind: 'set-aside-by-owner',
  });
});
