import { hiddenFolders } from '#hidden/ipc';
import type { HostWorkerConfig, OriginalPlace, PinnedCopy } from '#photos/host-config';
import { hostCatalogFile, photoIndexFile, ratingsFile } from '#photos/main/catalog-files';
import { PhotoBackendClient } from '#photos/main/client';
import { HostBackendClient } from '#photos/main/host-client';
import { thumbnailDirectory } from '#photos/main/thumbnail-directory';
import type { Command } from '@prism/keybindings';
import {
  getRenderAcceleration,
  type RenderAcceleration,
  setRenderAcceleration,
} from '@prism/media';
import { type AddFilesResult, COMMAND_CHANNEL, Listeners, type SavedHost } from '@prism/shared';
import type { EditingRoles } from '@prism/sync';
import { type MessagePortMain, webContents } from 'electron';
import { randomUUID } from 'node:crypto';

/** Common lifecycle and RPC surface shared by local folder workers and host workers. */
interface LibrarySessionClient {
  call: PhotoBackendClient['call'];
  connect: () => Promise<MessagePortMain>;
  pauseBackgroundWork: (paused: boolean) => void;
  setRenderAcceleration: (acceleration: RenderAcceleration) => void;
  stop: () => void;
}

/** A local or SMB folder opened directly by this computer. */
export interface FolderSession {
  client: PhotoBackendClient;
  /** Names the session in its originals' URLs, which outlive nothing but the session. */
  id: string;
  kind: 'folder';
  /** The folder open, as the user picked it. */
  root: string;
}

/** A library served by a paired Prism Host. */
export interface HostSession {
  /** Worker client plugged in by `host-worker`, or `null` when only streaming host media. */
  client: LibrarySessionClient | null;
  /** Paired Prism Host serving this library. */
  hostId: string;
  /** Names the session in its originals' and previews' URLs, valid while the session is open. */
  id: string;
  kind: 'host';
  /** Library identifier on that host. */
  libraryId: string;
  /** Which host to read an original from: another one, such as a mirror, while its own is offline. */
  locateOriginal: (entryId: string) => Promise<OriginalPlace | null>;
  /** Adds files on this computer to a folder of the library, through its outbox. */
  addFiles?: (folderId: string, sourcePaths: string[]) => Promise<AddFilesResult>;
  /** The copy this computer keeps of an original, if its folder is pinned; see `PinnedCopy`. */
  pinnedCopy?: (entryId: string) => Promise<PinnedCopy | null>;
}

/** Open library session for one window: either a local/SMB folder or a paired Prism Host. */
export type Session = FolderSession | HostSession;

/** Options for opening a host-backed library session for a window. */
export interface OpenHostSessionOptions {
  client?: LibrarySessionClient | null;
  hostId: string;
  id?: string;
  libraryId: string;
  locateOriginal: HostSession['locateOriginal'];
  addFiles?: HostSession['addFiles'];
  pinnedCopy?: HostSession['pinnedCopy'];
}

/** The library each window has open, by its web contents' ID. */
const sessions = new Map<number, Session>();

/**
 * Whether the user paused background work, which is sent to every library worker. It is kept
 * only while the app runs, so every launch starts unpaused.
 */
let backgroundPaused = false;
const backgroundPauseListeners = new Listeners<boolean>();

export function isBackgroundWorkPaused(): boolean {
  return backgroundPaused;
}

/** Pauses or resumes every library's background work, now and as each opens. */
export function pauseBackgroundWork(paused: boolean): void {
  backgroundPaused = paused;
  for (const session of sessions.values()) {
    session.client?.pauseBackgroundWork(paused);
  }
  backgroundPauseListeners.tell(paused);
}

/**
 * Calls `listener` whenever background work is paused or resumed, as the menu and the windows
 * show which.
 */
export function onBackgroundWorkPaused(listener: (paused: boolean) => void): () => void {
  return backgroundPauseListeners.add(listener);
}

/**
 * Sets what runs the edits of the photos Prism renders, in the main process and in every library
 * worker, now and as each opens.
 */
export function setRenderAccelerationEverywhere(acceleration: RenderAcceleration): void {
  setRenderAcceleration(acceleration);
  for (const session of sessions.values()) {
    session.client?.setRenderAcceleration(acceleration);
  }
}

export function closeSession(owner: number): void {
  sessions.get(owner)?.client?.stop();
  sessions.delete(owner);
}

/**
 * Opens `root` for `owner`, closing whatever library it had open. `upgrading` is called if the
 * catalog is upgraded first.
 */
export function openSession(owner: number, root: string, upgrading: () => void): FolderSession {
  closeSession(owner);
  const session: FolderSession = {
    client: new PhotoBackendClient(
      root,
      thumbnailDirectory(),
      { index: photoIndexFile(), ratings: ratingsFile() },
      upgrading,
    ),
    id: randomUUID(),
    kind: 'folder',
    root,
  };
  session.client.pauseBackgroundWork(backgroundPaused);
  session.client.setRenderAcceleration(getRenderAcceleration());
  session.client.onDetailsForgotten(() => refreshOtherWindows(owner));
  session.client.onFolderRenamed(({ from, to }) => {
    hiddenFolders.renameFolder(sessionStorageKey(session), from, to).catch(() => null);
  });
  sessions.set(owner, session);
  return session;
}

/** Launches a `host-worker` utility process and opens a host-backed session for `owner`. */
export interface OpenHostLibraryOptions {
  host: SavedHost;
  identityFile: string;
  libraryId: string;
  /** The other paired hosts that have the library; see `OtherHost`. */
  otherHosts: SavedHost[];
  prismVersion: string;
  upgrading: () => void;
  /** Told the roles of the host and this computer, on each connection and when one changes. */
  rolesHeard: (roles: EditingRoles) => void;
}

/**
 * Opens `options.libraryId` on paired host `options.host` for `owner`, spawning a dedicated
 * `host-worker` utility process and wiring `locateOriginal` for `media:` streaming.
 */
export function openHostLibrary(
  owner: number,
  options: OpenHostLibraryOptions,
): { client: HostBackendClient; session: HostSession } {
  const { host, identityFile, libraryId, otherHosts, prismVersion, upgrading, rolesHeard } =
    options;
  const config: HostWorkerConfig = {
    addresses: { ...host.addresses },
    cacheDirectory: thumbnailDirectory(),
    catalogFile: hostCatalogFile(host.hostId, libraryId),
    deviceRole: host.role,
    displayName: host.displayName,
    fingerprint: host.fingerprint,
    hostId: host.hostId,
    hostRole: host.hostRole,
    identityFile,
    libraryId,
    libraryName: host.libraryName ?? host.displayName,
    otherHosts,
    port: host.port,
    prismVersion,
  };
  const client = new HostBackendClient(config, { rolesHeard, upgrading });
  const session = openHostSession(owner, {
    addFiles: (folderId, sourcePaths) => client.addFiles(folderId, sourcePaths),
    client,
    hostId: host.hostId,
    libraryId,
    locateOriginal: (entryId) => client.locateOriginal(entryId),
    pinnedCopy: (entryId) => client.pinnedCopy(entryId),
  });
  client.onFolderRenamed(({ from, to }) => {
    hiddenFolders.renameFolder(sessionStorageKey(session), from, to).catch(() => null);
  });
  return { client, session };
}

/** Opens a host-backed library session for `owner`, closing whatever library it had open. */
export function openHostSession(owner: number, options: OpenHostSessionOptions): HostSession {
  closeSession(owner);
  const session: HostSession = {
    client: options.client ?? null,
    hostId: options.hostId,
    id: options.id ?? randomUUID(),
    kind: 'host',
    libraryId: options.libraryId,
    locateOriginal: options.locateOriginal,
    ...(options.addFiles ? { addFiles: options.addFiles } : {}),
    ...(options.pinnedCopy ? { pinnedCopy: options.pinnedCopy } : {}),
  };
  session.client?.pauseBackgroundWork(backgroundPaused);
  session.client?.setRenderAcceleration(getRenderAcceleration());
  sessions.set(owner, session);
  return session;
}

/** Stable storage key for remembering per-library sidebar state across folder and host sessions. */
export function sessionStorageKey(session: Session): string {
  switch (session.kind) {
    case 'folder': {
      return session.root;
    }
    case 'host': {
      return `host:${session.hostId}:${session.libraryId}`;
    }
    // No default
  }
}

/** The session of any window that has the library `storageKey` open; see `sessionStorageKey`. */
export function sessionOfLibrary(storageKey: string): Session | undefined {
  return [...sessions.values()].find((session) => sessionStorageKey(session) === storageKey);
}

/**
 * Has every other window with a local folder open refresh. A forget of every photo's details
 * reaches every folder library's photos, as they share the local catalog file, whereas each host
 * session keeps its own catalog file.
 */
function refreshOtherWindows(owner: number) {
  for (const [other, session] of sessions) {
    if (other !== owner && session.kind === 'folder') {
      webContents.fromId(other)?.send(COMMAND_CHANNEL, 'refresh' satisfies Command);
    }
  }
}

export function sessionOf(owner: number): Session | undefined {
  return sessions.get(owner);
}

/** The session an original's or preview's URL names. */
export function sessionWithId(id: string): Session | undefined {
  return [...sessions.values()].find((session) => session.id === id);
}

/**
 * Has each library worker save what it must before the app quits: the records of its runs to
 * Prism's Trash under way, so the Trash shows all they moved, and its tree's listing; see
 * `saveBeforeQuitting`. A worker that fails or has not started counts as done.
 */
export function saveLibrariesBeforeQuitting(): Promise<unknown> {
  const saves: Promise<unknown>[] = [];
  for (const session of sessions.values()) {
    if (session.client) {
      saves.push(session.client.call('saveBeforeQuitting'));
    }
  }
  return Promise.allSettled(saves);
}

/** Pushes the current locked hidden folders to matching open workers (or every open worker). */
export async function syncHiddenFoldersToSessions(storageKey?: string): Promise<void> {
  await hiddenFolders.ensureLoaded();
  const updates: Promise<unknown>[] = [];
  for (const session of sessions.values()) {
    const key = sessionStorageKey(session);
    if (storageKey !== undefined && key !== storageKey) {
      continue;
    }
    if (session.client) {
      updates.push(
        session.client.call('setExcludedFolders', hiddenFolders.excludedFoldersFor(key)),
      );
    }
  }
  await Promise.allSettled(updates);
}

export function closeAllSessions(): void {
  for (const owner of sessions.keys()) {
    closeSession(owner);
  }
}
