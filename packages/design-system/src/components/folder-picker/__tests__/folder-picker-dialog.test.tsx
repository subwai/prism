import '#__tests__/style.css';
import { browseFakeFolders } from '#components/folder-picker/__tests__/fake-folders';
import type { FolderContents } from '#components/folder-picker/folder-listing';
import { FolderPickerDialog } from '#components/folder-picker/folder-picker-dialog';
import { describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { userEvent } from 'vitest/browser';

const PHOTOS = String.raw`D:\Photos`;

async function openPicker({
  browseFolders = vi.fn(browseFakeFolders),
  initialFolderPath = PHOTOS,
}: { browseFolders?: typeof browseFakeFolders; initialFolderPath?: string | null } = {}) {
  const onClose = vi.fn();
  const onChoose = vi.fn((_folderPath: string) => Promise.resolve());
  const screen = await render(
    <FolderPickerDialog
      title="Choose Library Folder"
      confirmLabel="Use This Folder"
      source={{
        browseFolders,
        describeError: (error) => (error instanceof Error ? error.message : String(error)),
      }}
      initialFolderPath={initialFolderPath}
      isMac={false}
      onChoose={onChoose}
      onClose={onClose}
    />,
  );
  const field = screen.getByRole('combobox', { name: 'Folder path' });
  await expect.element(field).toHaveFocus();
  const folderNames = () =>
    screen
      .getByRole('option')
      .elements()
      .map((option) => option.textContent);
  const trail = screen.getByRole('navigation', { name: 'Chosen folder' });
  const useButton = screen.getByRole('button', { name: 'Use This Folder' });
  return { field, folderNames, onChoose, onClose, screen, trail, useButton };
}

describe('FolderPickerDialog', () => {
  test('narrows the folders as a name is typed, and opens the first match with Enter', async () => {
    const { field, folderNames, onChoose } = await openPicker();
    await expect.element(field).toHaveValue('D:\\Photos\\');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Archive', 'Best of 2023']);

    await userEvent.keyboard('202');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Best of 2023']);

    await userEvent.keyboard('4{Enter}');
    await expect.element(field).toHaveValue('D:\\Photos\\2024\\');
    await expect.poll(folderNames).toEqual(['Iceland']);

    // With no name typed, Enter uses the folder the picker is in, not the first one inside it.
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => onChoose).toHaveBeenCalledExactlyOnceWith(String.raw`D:\Photos\2024`);
  });

  test('opens the folder the arrow keys move to', async () => {
    const { field, folderNames } = await openPicker();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    await expect.element(field).toHaveValue('D:\\Photos\\Archive\\');
    await expect.poll(folderNames).toEqual([]);
  });

  test('goes up a folder at a time to the drives, by its button or keys', async () => {
    const { field, folderNames, screen, useButton } = await openPicker();
    const upButton = screen.getByRole('button', { name: 'Go up a folder' });
    await upButton.click();
    await expect.element(field).toHaveValue('D:\\');
    await expect.element(field).toHaveFocus();
    await expect
      .element(screen.getByRole('option', { name: /System Volume Information/u }))
      .toHaveAttribute('aria-disabled', 'true');

    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    await expect.element(field).toHaveValue('');
    await expect.poll(folderNames).toEqual(['C:\\', 'D:\\']);
    await expect.element(upButton).toBeDisabled();
    await expect.element(useButton).toBeDisabled();
  });

  test('uses a path typed in full, and says when there is no such folder', async () => {
    const { field, onChoose, screen, useButton } = await openPicker({ initialFolderPath: null });

    await field.fill(String.raw`D:\Nowhere\2024`);
    await expect.element(screen.getByText('Folder does not exist on the host.')).toBeVisible();
    await expect.element(useButton).toBeDisabled();

    await field.fill(PHOTOS);
    await useButton.click();
    await expect.poll(() => onChoose).toHaveBeenCalledExactlyOnceWith(PHOTOS);
  });

  test('shows the folder typed last when an earlier one is slower to load', async () => {
    const browseFolders = vi.fn(browseFakeFolders);
    const { field, folderNames } = await openPicker({ browseFolders });
    const slowLoad = Promise.withResolvers<FolderContents>();
    browseFolders.mockReturnValueOnce(slowLoad.promise);

    await field.fill('C:\\');
    await field.fill('D:\\Photos\\2024\\');
    slowLoad.resolve({ currentPath: 'C:\\', entries: [], parentPath: null });
    await expect.poll(folderNames).toEqual(['Iceland']);
  });

  test('opens a pasted path with Enter once its folders are in', async () => {
    const browseFolders = vi.fn(browseFakeFolders);
    const { field, folderNames } = await openPicker({ browseFolders });
    const load = Promise.withResolvers<FolderContents>();
    browseFolders.mockReturnValueOnce(load.promise);

    await field.fill(String.raw`C:\Users`);
    await userEvent.keyboard('{Enter}');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Archive', 'Best of 2023']);
    load.resolve(await browseFakeFolders('C:\\'));
    await expect.element(field).toHaveValue('C:\\Users\\');
  });

  test('ignores Enter until the folders for what is typed are in', async () => {
    const browseFolders = vi.fn(browseFakeFolders);
    const { field, folderNames, onChoose } = await openPicker({ browseFolders });
    const load = Promise.withResolvers<FolderContents>();
    browseFolders.mockReturnValueOnce(load.promise);

    await field.fill('C:\\');
    await userEvent.keyboard('{Enter}');
    load.resolve({ currentPath: 'C:\\', entries: [], parentPath: null });
    await expect.poll(folderNames).toEqual([]);
    await expect.element(field).toHaveValue('C:\\');
    expect(onChoose).not.toHaveBeenCalled();
  });

  test('keeps few rows of a folder of thousands, and brings the one moved to into view', async () => {
    const browseFolders = vi.fn(browseFakeFolders);
    browseFolders.mockResolvedValue({
      currentPath: PHOTOS,
      entries: Array.from({ length: 5000 }, (_unused, index) => ({
        hasSubfolders: false,
        name: `Trip ${index}`,
        path: `${PHOTOS}\\Trip ${index}`,
        readable: true,
      })),
      parentPath: 'D:\\',
    });
    const { folderNames, screen } = await openPicker({ browseFolders });
    await expect.element(screen.getByRole('option', { exact: true, name: 'Trip 0' })).toBeVisible();
    expect(folderNames().length).toBeLessThan(60);

    await userEvent.keyboard('{ArrowUp}');
    await expect.element(screen.getByRole('option', { name: 'Trip 4999' })).toBeInViewport();
  });

  test('selects a folder with a click, to use without opening it', async () => {
    const { field, onChoose, screen, trail, useButton } = await openPicker();
    await screen.getByRole('option', { name: '2024' }).click();
    await expect
      .element(screen.getByRole('option', { name: '2024' }))
      .toHaveAttribute('aria-selected', 'true');
    await expect.element(field).toHaveValue('D:\\Photos\\');
    await expect
      .element(trail.getByRole('button', { name: '2024' }))
      .toHaveAttribute('aria-current', 'location');

    await useButton.click();
    await expect.poll(() => onChoose).toHaveBeenCalledExactlyOnceWith(String.raw`D:\Photos\2024`);
  });

  test('opens a folder with a double click or its arrow, and any folder above by the trail', async () => {
    const { field, folderNames, screen, trail } = await openPicker({ initialFolderPath: 'D:\\' });
    await screen.getByRole('option', { name: 'Photos' }).dblClick();
    await expect.element(field).toHaveValue('D:\\Photos\\');

    await screen.getByTitle('Open “2024”').click();
    await expect.poll(folderNames).toEqual(['Iceland']);
    await expect.element(field).toHaveFocus();

    await trail.getByRole('button', { name: 'D:\\' }).click();
    await expect.element(field).toHaveValue('D:\\');
    await trail.getByRole('button', { name: 'Computer' }).click();
    await expect.poll(folderNames).toEqual(['C:\\', 'D:\\']);
  });

  test('goes up from a folder the host shares on its own to the list of those', async () => {
    const shared = { hasSubfolders: true, name: 'library', path: '/library', readable: true };
    const browseFolders = vi.fn((folderPath: string | null) =>
      Promise.resolve<FolderContents>(
        folderPath === null
          ? { currentPath: null, entries: [shared], parentPath: null }
          : { currentPath: '/library', entries: [], parentPath: null },
      ),
    );
    const { field, folderNames, screen } = await openPicker({
      browseFolders,
      initialFolderPath: '/library',
    });
    await screen.getByRole('button', { name: 'Go up a folder' }).click();
    await expect.element(field).toHaveValue('');
    await expect.poll(folderNames).toEqual(['library']);
  });

  test('reads a folder again when told to after it failed', async () => {
    const browseFolders = vi.fn(browseFakeFolders);
    browseFolders.mockRejectedValueOnce(new Error('The host is offline.'));
    const { field, folderNames, screen } = await openPicker({ browseFolders });
    await expect.element(screen.getByText('The host is offline.')).toBeVisible();
    await screen.getByRole('button', { name: 'Try Again' }).click();
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Archive', 'Best of 2023']);
    await expect.element(field).toHaveFocus();
  });

  test('closes with Escape, and says why the host refused a folder', async () => {
    const { onChoose, onClose, screen, useButton } = await openPicker();
    onChoose.mockRejectedValue(new Error('Host can’t read that folder.'));
    await useButton.click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Host can’t read that folder.');
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    await expect.poll(() => onClose).toHaveBeenCalledOnce();
  });
});
