import type { FolderContents } from '#components/folder-picker/folder-listing';

/** The folders of a made-up Windows computer, by the folder they are in; `''` holds its disks. */
const FAKE_FOLDERS: Record<string, readonly string[]> = {
  '': ['C:\\', 'D:\\'],
  'C:\\': ['Users', 'Windows'],
  'D:\\': ['Photos', 'System Volume Information'],
  [String.raw`D:\Photos`]: ['.thumbnails', '2023', '2024', 'Archive', 'Best of 2023'],
  [String.raw`D:\Photos\2024`]: ['Iceland'],
  [String.raw`D:\Photos\Archive`]: [],
};

const UNREADABLE_FOLDER = 'System Volume Information';

/** Lists the made-up folders as a Prism Host does, whose paths end in no separator. */
export function browseFakeFolders(folderPath: string | null): Promise<FolderContents> {
  if (folderPath === null) {
    return Promise.resolve({ currentPath: null, entries: listFolders(''), parentPath: null });
  }
  const isDrive = /^[A-Z]:\\$/u.test(folderPath);
  const currentPath = isDrive ? folderPath : folderPath.replace(/\\$/u, '');
  if (!FAKE_FOLDERS[currentPath]) {
    return Promise.reject(new Error('Folder does not exist on the host.'));
  }
  const parent = currentPath.slice(0, currentPath.lastIndexOf('\\'));
  return Promise.resolve({
    currentPath,
    entries: listFolders(currentPath),
    parentPath: isDrive ? null : parent.replace(/:$/u, ':\\'),
  });
}

function listFolders(parent: string): FolderContents['entries'] {
  const prefix = parent === '' || parent.endsWith('\\') ? parent : `${parent}\\`;
  return (FAKE_FOLDERS[parent] ?? []).map((name) => ({
    hasSubfolders: (FAKE_FOLDERS[`${prefix}${name}`] ?? []).length > 0,
    isDrive: parent === '',
    name,
    path: `${prefix}${name}`,
    readable: name !== UNREADABLE_FOLDER,
  }));
}
