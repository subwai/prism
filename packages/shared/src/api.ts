import type { MenuPosition } from '#entry-menu';
import type { FrameTVAPI } from '#frame-tv';
import type { HandOverAPI } from '#hand-over';
import type { HiddenFoldersAPI } from '#hidden-folders';
import type { HostsAPI } from '#hosts';
import type { OutboxAPI } from '#outbox';
import type { PhotosAPI } from '#photos';
import type { PinnedOriginalsAPI } from '#pinned-originals';
import type { TrashAPI } from '#trash';
import type { Command } from '@prism/keybindings';

/** The keyboard shortcuts: the app's defaults, and the user's from `keybindings.json`. */
export interface KeybindingsState {
  /** The rules in `default-keybindings.jsonc`, which ships with the app. */
  defaults: unknown;
  /** The rules in the user's file, or the last ones that could be read while it does not parse. */
  user: unknown;
  /** A problem reading the file as a whole, such as a JSON syntax error. */
  error: string | null;
}

/** Where an app update stands: none in hand, being looked for, downloading, or waiting to install. */
export type UpdateState = 'idle' | 'checking' | 'downloading' | 'ready';

/** The result of an update check the user started. The window shows it briefly. */
export interface UpdateNotice {
  message: string;
  /** Whether the check failed, rather than finding an update or none. */
  warning: boolean;
}

/**
 * Everything the window can ask of the app, on `globalThis.app`. The page builds it from the
 * preload's `MainProcessAPI` and its own calls to the open library's worker.
 */
export interface AppAPI {
  appearance: {
    /**
     * The accent colour the user chose for the system, as CSS colour text, or `null` when there
     * is none to follow, so the app keeps its own.
     */
    getAccentColor: () => Promise<string | null>;
    /** Subscribes to changes of the system's accent colour; returns the unsubscribe function. */
    onAccentColorChange: (listener: (color: string | null) => void) => () => void;
  };
  fullScreen: {
    /**
     * Takes the window into full screen, in a Space of its own on macOS, or out of it. Resolves
     * once the transition has finished, with whether anything changed: `false` if the window
     * already was in that state.
     */
    set: (fullScreen: boolean) => Promise<boolean>;
    /**
     * Subscribes to the window leaving full screen another way, such as with its green button.
     * Returns the unsubscribe function.
     */
    onChange: (listener: (fullScreen: boolean) => void) => () => void;
  };
  /** Subscribes to menu commands; returns the unsubscribe function. */
  onCommand: (listener: (command: Command) => void) => () => void;
  /** Discovering, pairing with, and managing Prism Hosts in the main process. */
  hosts: HostsAPI;
  /** Showing photos on a TV that hangs as a picture frame. */
  frameTV: FrameTVAPI;
  /** Hiding folders locally and locking/unlocking access in the main process. */
  hidden: HiddenFoldersAPI;
  /** Handing this Mac's catalog of a library on a share to its Prism Host. */
  handOver: HandOverAPI;
  keybindings: {
    get: () => Promise<KeybindingsState>;
    /** Subscribes to edits of `keybindings.json`; returns the unsubscribe function. */
    onChange: (listener: (state: KeybindingsState) => void) => () => void;
    /** Opens `keybindings.json` in the system's editor, creating it first if need be. */
    open: () => Promise<void>;
  };
  menu: {
    /**
     * Opens the app's menu, with File, Edit and the rest, at `position`, for the menu button
     * that stands in for a menu bar on Windows.
     */
    popUp: (position: MenuPosition) => Promise<void>;
  };
  updates: {
    /** Subscribes to what checks for updates find; returns the unsubscribe function. */
    onNotice: (listener: (notice: UpdateNotice) => void) => () => void;
    /**
     * Calls `listener` once an update has downloaded, at once if one already has; returns the
     * unsubscribe function.
     */
    onReady: (listener: () => void) => () => void;
    /** Quits, installs the downloaded update and opens it again. */
    install: () => Promise<void>;
  };
  /** The logs the `DEBUG` environment variable turns on, which the window logs too; see `debug`. */
  debug: string;
  /** Whether the app runs unpackaged, which opens up tools such as the design system catalog. */
  development: boolean;
  /** `process.platform`, so the renderer can show the right shortcuts. */
  platform: string;
  photos: PhotosAPI;
  /** Moving a view's matches to the Trash, through the open library's worker, as with `photos`. */
  trash: TrashAPI;
  /** What waits to reach the primary host from a library on a host, as with `photos`. */
  outbox: OutboxAPI;
  /** The originals this Mac keeps of a library on a host, as with `photos`. */
  pinnedOriginals: PinnedOriginalsAPI;
}

/**
 * What the preload gives the page, on `globalThis.mainProcess`: everything in `AppAPI` that the
 * main process answers. The page calls the library's worker itself, so the worker's answers reach
 * it without a copy through the preload.
 */
export type MainProcessAPI = Omit<AppAPI, 'outbox' | 'photos' | 'pinnedOriginals' | 'trash'> & {
  photos: PhotosMainAPI;
  outbox: Pick<OutboxAPI, 'addPhotos'>;
};

/**
 * The part of `PhotosAPI` that the main process answers, which the preload gives the page: picking
 * and remembering folders, menus, original files and pausing background work. The page asks the
 * library's worker everything else itself.
 */
export type PhotosMainAPI = Pick<
  PhotosAPI,
  | 'closeFolder'
  | 'currentFolder'
  | 'getOriginalURL'
  | 'onBackgroundWorkPaused'
  | 'onUpgrading'
  | 'openFolder'
  | 'openHostLibrary'
  | 'openedFolders'
  | 'pauseBackgroundWork'
  | 'rememberCurrentFolder'
  | 'rememberOpenedFolders'
  | 'rememberViewPreferences'
  | 'restoreLibrary'
  | 'showEntryMenu'
  | 'viewPreferences'
>;

/**
 * What the preload posts to the page, with `window.postMessage`, along with the port to the
 * library's worker. The page takes one port per library session, as each opening of a library
 * starts a new one.
 */
export interface WorkerPortHandoff {
  kind: typeof WORKER_PORT_HANDOFF;
  /** The ID of the library session the port belongs to, as `PhotoRoot.session` gives it. */
  session: string;
}
export const WORKER_PORT_HANDOFF = 'prism:library-worker-port';
