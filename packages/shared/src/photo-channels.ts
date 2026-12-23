/**
 * The channels on which the window asks the main process. For everything else about the open
 * library, the window asks the library's worker directly, over the message port that arrives on
 * `worker` when the library opens, with the ID of the library's session.
 */
export const PHOTO_CHANNELS = {
  addPhotos: 'photos:add-photos',
  backgroundWorkPaused: 'photos:background-work-paused',
  closeFolder: 'photos:close-folder',
  currentFolder: 'photos:current-folder',
  getOriginalURL: 'photos:get-original-url',
  isBackgroundWorkPaused: 'photos:is-background-work-paused',
  openFolder: 'photos:open-folder',
  openHostLibrary: 'photos:open-host-library',
  openedFolders: 'photos:opened-folders',
  pauseBackgroundWork: 'photos:pause-background-work',
  rememberCurrentFolder: 'photos:remember-current-folder',
  rememberOpenedFolders: 'photos:remember-opened-folders',
  rememberViewPreferences: 'photos:remember-view-preferences',
  restoreLibrary: 'photos:restore-library',
  showEntryMenu: 'photos:show-entry-menu',
  upgrading: 'photos:upgrading',
  viewPreferences: 'photos:view-preferences',
  worker: 'photos:worker',
} as const;
