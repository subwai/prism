import '#style.css';
import { browseFakeFolders } from '#__tests__/fake-folders';
import { createFakeHostApi } from '#__tests__/fake-host-api';
import { FolderPickerDialog } from '#components/folder-picker/folder-picker-dialog';
import type { HostFolderBrowseResponse } from '@prism/sync';
import { describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { userEvent } from 'vitest/browser';

const PHOTOS = String.raw`D:\Photos`;

async function openPicker({
  api = createFakeHostApi().api,
  initialFolderPath = PHOTOS,
}: { api?: ReturnType<typeof createFakeHostApi>['api']; initialFolderPath?: string | null } = {}) {
  const onClose = vi.fn();
  const onSelected = vi.fn();
  const screen = await render(
    <FolderPickerDialog
      api={api}
      initialFolderPath={initialFolderPath}
      onClose={onClose}
      onSelected={onSelected}
    />,
  );
  const field = screen.getByRole('combobox', { name: 'Folder path' });
  await expect.element(field).toHaveFocus();
  const folderNames = () =>
    screen
      .getByRole('option')
      .elements()
      .map((option) => option.textContent);
  return { api, field, folderNames, onClose, onSelected, screen };
}

describe('FolderPickerDialog', () => {
  test('narrows the folders as a name is typed, and opens the first match with Enter', async () => {
    const { api, field, folderNames, onSelected } = await openPicker();
    await expect.element(field).toHaveValue('D:\\Photos\\');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Archive', 'Best of 2023']);

    await userEvent.keyboard('202');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Best of 2023']);

    await userEvent.keyboard('4{Enter}');
    await expect.element(field).toHaveValue('D:\\Photos\\2024\\');
    await expect.poll(folderNames).toEqual(['Iceland']);

    // With no name typed, Enter uses the folder the picker is in, not the first one inside it.
    await userEvent.keyboard('{Enter}');
    await expect.poll(() => onSelected).toHaveBeenCalledOnce();
    expect(api.setLibraryRoot).toHaveBeenCalledWith(String.raw`D:\Photos\2024`);
  });

  test('opens the folder the arrow keys move to', async () => {
    const { field, folderNames } = await openPicker();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    await expect.element(field).toHaveValue('D:\\Photos\\Archive\\');
    await expect.poll(folderNames).toEqual([]);
  });

  test('goes up a folder at a time to the drives, by its button or keys', async () => {
    const { field, folderNames, screen } = await openPicker();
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
    await expect.element(screen.getByRole('button', { name: 'Use This Folder' })).toBeDisabled();
  });

  test('uses a path typed in full, and says when there is no such folder', async () => {
    const { api, field, onClose, screen } = await openPicker({ initialFolderPath: null });
    const useButton = screen.getByRole('button', { name: 'Use This Folder' });

    await field.fill(String.raw`D:\Nowhere\2024`);
    await expect.element(screen.getByText('Folder does not exist on the host.')).toBeVisible();
    await expect.element(useButton).toBeDisabled();

    await field.fill(PHOTOS);
    await useButton.click();
    await expect.poll(() => onClose).toHaveBeenCalledOnce();
    expect(api.setLibraryRoot).toHaveBeenCalledWith(PHOTOS);
  });

  test('shows the folder typed last when an earlier one is slower to load', async () => {
    const { api } = createFakeHostApi();
    const { field, folderNames } = await openPicker({ api });
    const slowLoad = Promise.withResolvers<HostFolderBrowseResponse>();
    vi.mocked(api.browseFolders).mockReturnValueOnce(slowLoad.promise);

    await field.fill('C:\\');
    await field.fill('D:\\Photos\\2024\\');
    slowLoad.resolve({ currentPath: 'C:\\', entries: [], parentPath: null });
    await expect.poll(folderNames).toEqual(['Iceland']);
  });

  test('opens a pasted path with Enter once its folders are in', async () => {
    const { api } = createFakeHostApi();
    const { field, folderNames } = await openPicker({ api });
    const load = Promise.withResolvers<HostFolderBrowseResponse>();
    vi.mocked(api.browseFolders).mockReturnValueOnce(load.promise);

    await field.fill(String.raw`C:\Users`);
    await userEvent.keyboard('{Enter}');
    await expect.poll(folderNames).toEqual(['2023', '2024', 'Archive', 'Best of 2023']);
    load.resolve(await browseFakeFolders('C:\\'));
    await expect.element(field).toHaveValue('C:\\Users\\');
  });

  test('ignores Enter until the folders for what is typed are in', async () => {
    const { api } = createFakeHostApi();
    const { field, folderNames, onSelected } = await openPicker({ api });
    const load = Promise.withResolvers<HostFolderBrowseResponse>();
    vi.mocked(api.browseFolders).mockReturnValueOnce(load.promise);

    await field.fill('C:\\');
    await userEvent.keyboard('{Enter}');
    load.resolve({ currentPath: 'C:\\', entries: [], parentPath: null });
    await expect.poll(folderNames).toEqual([]);
    await expect.element(field).toHaveValue('C:\\');
    expect(onSelected).not.toHaveBeenCalled();
  });

  test('keeps few rows of a folder of thousands, and brings the one moved to into view', async () => {
    const { api } = createFakeHostApi();
    vi.mocked(api.browseFolders).mockResolvedValue({
      currentPath: PHOTOS,
      entries: Array.from({ length: 5000 }, (_unused, index) => ({
        hasSubfolders: false,
        name: `Trip ${index}`,
        path: `${PHOTOS}\\Trip ${index}`,
        readable: true,
      })),
      parentPath: 'D:\\',
    });
    const { folderNames, screen } = await openPicker({ api });
    await expect.element(screen.getByRole('option', { exact: true, name: 'Trip 0' })).toBeVisible();
    expect(folderNames().length).toBeLessThan(60);

    await userEvent.keyboard('{ArrowUp}');
    await expect.element(screen.getByRole('option', { name: 'Trip 4999' })).toBeInViewport();
  });

  test('closes with Escape, and says why the host refused a folder', async () => {
    const { api } = createFakeHostApi();
    vi.mocked(api.setLibraryRoot).mockRejectedValue(new Error('Host can’t read that folder.'));
    const { onClose, screen } = await openPicker({ api });
    await screen.getByRole('button', { name: 'Use This Folder' }).click();
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Host can’t read that folder.');
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    await expect.poll(() => onClose).toHaveBeenCalledOnce();
  });
});
