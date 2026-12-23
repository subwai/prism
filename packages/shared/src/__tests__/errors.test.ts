import { mainProcessErrorMessage } from '#errors';
import { expect, test } from 'vitest';

test('leaves out what Electron adds to an error from the main process', () => {
  const error = new Error(
    "Error invoking remote method 'host-app:browse-folders': HostControlApiError: Folder path must be an absolute path.",
  );
  expect(mainProcessErrorMessage(error)).toBe('Folder path must be an absolute path.');
  expect(mainProcessErrorMessage(new Error('The disk is busy.'))).toBe('The disk is busy.');
});
