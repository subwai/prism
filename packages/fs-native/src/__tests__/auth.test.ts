import { authenticateUser, canAuthenticateUser } from '@prism/fs-native';
import { expect, test } from 'vitest';

test('reports whether system user authentication is available as a boolean', () => {
  const available = canAuthenticateUser();
  expect(typeof available).toBe('boolean');
  if (process.platform === 'linux') {
    expect(available).toBe(false);
  }
});

test('returns unavailable on Linux without prompting the user', async () => {
  if (process.platform !== 'linux') {
    return;
  }
  const result = await authenticateUser('Test unlock');
  expect(result).toEqual({
    authenticated: false,
    cancelled: false,
    error: 'System authentication is not available on this platform.',
  });
});
