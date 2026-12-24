import { type FakeEntry, fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { renderApp } from '#components/__tests__/render';
import { changed, removed } from '#data/__tests__/fixtures';
import type { PhotoEntry } from '@prism/shared';
import small from '@prism/test-media/small.jpg?url';
import { beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { userEvent } from 'vitest/browser';

beforeEach(() => {
  // Keeps folder-navigation view transitions instant so clicks right after navigating do not wait.
  const style = document.createElement('style');
  style.textContent =
    '::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 0s !important; }';
  document.head.append(style);
  onTestFinished(() => style.remove());
});

function renameInTree(
  entries: FakeEntry[],
  targetPath: string,
  nextName: string,
  prefix = '',
): FakeEntry | null {
  for (const entry of entries) {
    const id = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (id === targetPath) {
      entry.name = nextName;
      return entry;
    }
    if ('children' in entry) {
      const found = renameInTree(entry.children, targetPath, nextName, id);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function entryKindOf(fake: FakeEntry): PhotoEntry['kind'] {
  if ('children' in fake) {
    return 'directory';
  }
  return 'video' in fake ? 'video' : 'image';
}

/** Builds a mutable fake folder API whose renameEntry moves entries in the backing tree. */
function mutableFolder(initial: FakeEntry[]) {
  const current = structuredClone(initial);
  let backing = fakeFolder(current);

  const api = fakeFolder(current);
  api.listSubfolders.mockImplementation((directoryId) => backing.listSubfolders(directoryId));
  api.listFoldersById.mockImplementation((ids) => backing.listFoldersById(ids));
  api.listWholeTree.mockImplementation(() => backing.listWholeTree());
  api.openView.mockImplementation((spec) => backing.openView(spec));
  api.viewRows.mockImplementation((viewId, version, start, count) =>
    backing.viewRows(viewId, version, start, count),
  );
  api.viewIndexOf.mockImplementation((viewId, version, entryId) =>
    backing.viewIndexOf(viewId, version, entryId),
  );
  api.getEntry.mockImplementation((id) => backing.getEntry(id));
  api.getOriginalURL.mockImplementation((id) => backing.getOriginalURL(id));
  api.renameEntry.mockImplementation((entryId, nextName) => {
    const parentId = entryId.includes('/') ? entryId.slice(0, entryId.lastIndexOf('/')) : '.';
    const nextId = parentId === '.' ? nextName : `${parentId}/${nextName}`;
    const moved = renameInTree(current, entryId, nextName);
    if (!moved) {
      return Promise.resolve({ error: `“${entryId}” not found.`, kind: 'failed' });
    }
    backing = fakeFolder(current);
    const kind = entryKindOf(moved);
    const oldEntry: PhotoEntry = {
      id: entryId,
      kind,
      name: entryId.split('/').at(-1) ?? entryId,
      parentId,
    };
    const newEntry: PhotoEntry = { id: nextId, kind, name: nextName, parentId };
    return Promise.resolve({
      changes: [removed(oldEntry), changed(newEntry)],
      entry: newEntry,
      kind: 'renamed',
    });
  });
  return api;
}

describe('rename interactions', () => {
  test('selects only the filename stem for files, keeping the extension and selection', async () => {
    const api = mutableFolder(PHOTOS);
    api.showEntryMenu.mockResolvedValue('rename');
    const { screen } = await renderApp({ api });

    await screen.getByRole('option', { name: 'landscape.jpg' }).click({ button: 'right' });
    const dialog = screen.getByRole('dialog', { name: 'Rename “landscape.jpg”' });
    await expect.element(dialog).toBeVisible();

    const input = dialog.getByRole('textbox', { name: 'Name' }).element() as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('landscape'.length);

    await userEvent.keyboard('sunset{Enter}');
    await expect.element(dialog).not.toBeInTheDocument();
    expect(api.renameEntry).toHaveBeenCalledWith('landscape.jpg', 'sunset.jpg');
    await expect
      .element(screen.getByRole('option', { name: 'sunset.jpg' }))
      .toHaveAttribute('aria-selected', 'true');
  });

  test('selects the whole name for folders, even when the name contains a dot', async () => {
    const api = mutableFolder([{ children: [], name: 'v1.0' }]);
    api.showEntryMenu.mockResolvedValue('rename');
    const { screen } = await renderApp({ api });

    await screen.getByRole('option', { name: 'v1.0' }).click({ button: 'right' });
    const dialog = screen.getByRole('dialog', { name: 'Rename “v1.0”' });
    await expect.element(dialog).toBeVisible();

    const input = dialog.getByRole('textbox', { name: 'Name' }).element() as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('v1.0'.length);
  });

  test('renaming the open folder updates its route folder and keeps it open', async () => {
    const api = mutableFolder([
      {
        children: [{ color: '#2a5d9f', height: 400, name: 'beach.jpg', url: small, width: 600 }],
        name: 'Trips',
      },
    ]);
    api.showEntryMenu.mockResolvedValue('rename');
    const { screen } = await renderApp({ api });

    const tree = screen.getByRole('tree', { name: 'Folders' });
    const grid = screen.getByRole('listbox', { name: 'Folder contents' });
    await tree.getByRole('treeitem', { name: 'Trips' }).click();
    await expect.element(grid.getByRole('option', { name: 'beach.jpg' })).toBeVisible();

    await tree.getByRole('treeitem', { name: 'Trips' }).click({ button: 'right' });
    const dialog = screen.getByRole('dialog', { name: 'Rename “Trips”' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Holidays');
    await userEvent.keyboard('{Enter}');

    await expect.poll(() => api.rememberCurrentFolder.mock.calls.at(-1)?.[1]).toBe('Holidays');
    await expect
      .element(tree.getByRole('treeitem', { name: 'Holidays' }))
      .toHaveAttribute('aria-selected', 'true');
    await expect.element(grid.getByRole('option', { name: 'beach.jpg' })).toBeVisible();
  });

  test('renaming an ancestor folder updates the open descendant folder route and keeps it open', async () => {
    const api = mutableFolder([
      {
        children: [
          {
            children: [{ color: '#2a5d9f', height: 400, name: 'day.jpg', url: small, width: 600 }],
            name: 'Rome',
          },
        ],
        name: 'Trips',
      },
    ]);
    api.showEntryMenu.mockResolvedValue('rename');
    const { screen } = await renderApp({ api });

    const tree = screen.getByRole('tree', { name: 'Folders' });
    const grid = screen.getByRole('listbox', { name: 'Folder contents' });
    await tree.getByRole('treeitem', { name: 'Trips' }).click();
    await grid.getByRole('option', { name: 'Rome' }).dblClick();
    await expect.element(grid.getByRole('option', { name: 'day.jpg' })).toBeVisible();

    await tree.getByRole('treeitem', { name: 'Trips' }).click({ button: 'right' });
    const dialog = screen.getByRole('dialog', { name: 'Rename “Trips”' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Holidays');
    await userEvent.keyboard('{Enter}');

    await expect.poll(() => api.rememberCurrentFolder.mock.calls.at(-1)?.[1]).toBe('Holidays/Rome');
    await expect
      .element(tree.getByRole('treeitem', { name: 'Rome' }))
      .toHaveAttribute('aria-selected', 'true');
    await expect.element(grid.getByRole('option', { name: 'day.jpg' })).toBeVisible();
  });
});
