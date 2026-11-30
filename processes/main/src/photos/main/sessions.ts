import { photoIndexFile, ratingsFile } from '#photos/main/catalog-files';
import { PhotoBackendClient } from '#photos/main/client';
import { thumbnailDirectory } from '#photos/main/thumbnail-directory';
import type { Command } from '@prism/keybindings';
import { COMMAND_CHANNEL, Listeners } from '@prism/shared';
import { webContents } from 'electron';
import { randomUUID } from 'node:crypto';

interface Session {
  /** Names the session in its originals' URLs, which outlive nothing but the session. */
  id: string;
  /** The folder open, as the user picked it. */
  root: string;
  client: PhotoBackendClient;
}

/** The folder each window has open, by its web contents' ID, each served by its own worker. */
const sessions = new Map<number, Session>();

/** Whether a Prism window is focused, which is sent to every library worker. */
let focused = false;

/** Tells every library worker whether a Prism window is focused, now and as each opens. */
export function sendFocusToWorkers(now: boolean): void {
  focused = now;
  for (const { client } of sessions.values()) {
    client.focus(focused);
  }
}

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
  for (const { client } of sessions.values()) {
    client.pauseBackgroundWork(paused);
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

export function closeSession(owner: number): void {
  sessions.get(owner)?.client.stop();
  sessions.delete(owner);
}

/**
 * Opens `root` for `owner`, closing the folder it had open. `upgrading` is called if the
 * catalog is upgraded first.
 */
export function openSession(owner: number, root: string, upgrading: () => void): Session {
  closeSession(owner);
  const session = {
    client: new PhotoBackendClient(
      root,
      thumbnailDirectory(),
      { index: photoIndexFile(), ratings: ratingsFile() },
      upgrading,
    ),
    id: randomUUID(),
    root,
  };
  session.client.focus(focused);
  session.client.pauseBackgroundWork(backgroundPaused);
  session.client.onDetailsForgotten(() => refreshOtherWindows(owner));
  sessions.set(owner, session);
  return session;
}

/**
 * Has every window with a library open, but `owner`'s, refresh. A forget of every photo's details
 * reaches every library's photos, as they share the catalog file, but the other libraries'
 * catalog threads didn't make those writes and can't tell, so only a refresh shows them.
 */
function refreshOtherWindows(owner: number) {
  for (const other of sessions.keys()) {
    if (other !== owner) {
      webContents.fromId(other)?.send(COMMAND_CHANNEL, 'refresh' satisfies Command);
    }
  }
}

export function sessionOf(owner: number): Session | undefined {
  return sessions.get(owner);
}

/** The session an original's URL names. */
export function sessionWithId(id: string): Session | undefined {
  return [...sessions.values()].find((session) => session.id === id);
}

/**
 * Has each library worker save what it must before the app quits: the records of its runs to
 * Prism's Trash under way, so the Trash shows all they moved, and its tree's listing; see
 * `saveBeforeQuitting`. A worker that fails or has not started counts as done.
 */
export function saveLibrariesBeforeQuitting(): Promise<unknown> {
  return Promise.allSettled(
    [...sessions.values()].map(({ client }) => client.call('saveBeforeQuitting')),
  );
}

export function closeAllSessions(): void {
  for (const owner of sessions.keys()) {
    closeSession(owner);
  }
}
