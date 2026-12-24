import { hostReadOnlyReason } from '#photos/host-config';
import { expect, test } from 'vitest';

test('only an owner’s or a member’s computer edits, and only while its host is the primary', () => {
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'member', hostRole: 'primary' })).toBeNull();
  expect(hostReadOnlyReason({ deviceRole: 'viewer', hostRole: 'primary' })).toMatch(/only view/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: 'mirror' })).toMatch(/primary host/u);
  expect(hostReadOnlyReason({ deviceRole: 'owner', hostRole: null })).toMatch(/primary host/u);
});
