import type { HostFolderBrowseResponse } from '@prism/sync';

/** The folders of a made-up Windows host, by the folder they are in; `''` holds its drives. */
const FAKE_FOLDERS: Record<string, readonly string[]> = {
  '': ['C:\\', 'D:\\'],
  'C:\\': ['Users', 'Windows'],
  'D:\\': ['Photos', 'System Volume Information'],
  [String.raw`D:\Photos`]: ['.thumbnails', '2023', '2024', 'Archive', 'Best of 2023'],
  [String.raw`D:\Photos\2024`]: ['Iceland'],
  [String.raw`D:\Photos\Archive`]: [],
};

const UNREADABLE_FOLDER = 'System Volume Information';

/** Lists the made-up host's folders as the real one does, whose paths end in no separator. */
export function browseFakeFolders(folderPath: string | null): Promise<HostFolderBrowseResponse> {
  const isDrive = /^[A-Z]:\\$/u.test(folderPath ?? '');
  const currentPath = isDrive ? folderPath : (folderPath?.replace(/\\$/u, '') ?? null);
  const names = FAKE_FOLDERS[currentPath ?? ''];
  if (!names) {
    return Promise.reject(
      new Error(
        "Error invoking remote method 'host-app:browse-folders': HostControlApiError: Folder does not exist on the host.",
      ),
    );
  }
  const parentOfNames = isDrive || currentPath === null ? (currentPath ?? '') : `${currentPath}\\`;
  return Promise.resolve({
    currentPath,
    entries: names.map((name) => ({
      hasSubfolders: false,
      name,
      path: `${parentOfNames}${name}`,
      readable: name !== UNREADABLE_FOLDER,
    })),
    parentPath: null,
  });
}
