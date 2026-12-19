import { sessionOf } from '#photos/main/sessions';
import type { AddFilesResult } from '@prism/shared';
import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron';

/**
 * Asks the person, in the open dialog, which photos and videos to add to the folder `folderId` of
 * the library on a host that the window `owner` has open, and hands them to its worker; `null`
 * if they picked none, or the window opened another library meanwhile.
 */
export async function addPhotosFromDialog(
  event: IpcMainInvokeEvent,
  { owner, folderId }: { owner: number; folderId: string },
): Promise<AddFilesResult | null> {
  const session = sessionOf(owner);
  const window = BrowserWindow.fromWebContents(event.sender);
  if (session?.kind !== 'host' || !session.addFiles) {
    throw new Error('Photos can be added only to a library on a Prism Host.');
  }
  if (!window) {
    return null;
  }
  const picked = await dialog.showOpenDialog(window, {
    buttonLabel: 'Add',
    properties: ['openFile', 'multiSelections'],
    title: 'Add Photos',
  });
  if (picked.canceled || picked.filePaths.length === 0 || sessionOf(owner) !== session) {
    return null;
  }
  return session.addFiles(folderId, picked.filePaths);
}
