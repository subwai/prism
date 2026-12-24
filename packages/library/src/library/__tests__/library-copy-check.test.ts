import { putLibraryCopyNote, removeLibraryCopyNote } from '#disk/library-copy-note';
import { Share, type ShareState } from '#disk/share/share';
import { folder } from '#library/__tests__/launches';
import { LibraryCopyCheck } from '#library/library-copy-check';
import { expect, test, vi } from 'vitest';

test('a folder is a copy while Prism Host’s note is in it, and the last answer stands offline', async () => {
  const root = await folder('library-copy-');
  let state: ShareState = 'online';
  const share = new Share(() => Promise.resolve({ folderAtRoot: '1:1', state }));
  const check = new LibraryCopyCheck(root, share);
  const heard = vi.fn();
  check.onChange(heard);
  const foundCopy = async (isCopy: boolean) => {
    await share.check();
    await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(isCopy), { interval: 2 });
    expect(check.isCopy).toBe(isCopy);
  };

  await putLibraryCopyNote(root);
  expect(check.isCopy).toBe(false);
  await foundCopy(true);

  // An unplugged disk can leave an empty folder, which says nothing about the library.
  await removeLibraryCopyNote(root);
  state = 'offline';
  await share.check();
  expect(check.isCopy).toBe(true);

  state = 'online';
  await foundCopy(false);
  expect(heard).toHaveBeenCalledTimes(2);
});
