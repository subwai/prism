import { hiddenFolders, sendHiddenStatusToWindow } from '#hidden/ipc';
import {
  getHostLaunchInfo,
  onSavedHostsChange,
  rememberRoles,
  retainDiscoveryForOfflineHost,
} from '#hosts';
import { createHostAddressSync } from '#photos/main/host-address-sync';
import type { LastLibrary } from '#photos/main/remembered/last-library';
import { openHostLibrary, openSession, sessionStorageKey } from '#photos/main/sessions';
import { PHOTO_CHANNELS, type PhotoRoot } from '@prism/shared';
import type { IpcMainInvokeEvent, WebContents } from 'electron';

/** Tells the window whether the catalog is being upgraded, which can take a minute. */
function sendUpgrading(window: WebContents, upgrading: boolean) {
  if (!window.isDestroyed()) {
    window.send(PHOTO_CHANNELS.upgrading, upgrading);
  }
}

/**
 * Opens the folder `root` for the window asking, and gives it a port to call the library worker
 * on, with the session's ID; the port arrives before the folder does.
 */
async function openFolder(event: IpcMainInvokeEvent, owner: number, root: string) {
  await hiddenFolders.ensureLoaded();
  const session = openSession(owner, root, () => sendUpgrading(event.sender, true));
  const { client, id } = session;
  const folder = await client.folder.finally(() => sendUpgrading(event.sender, false));
  // Apply locked hidden folders before handing the port to the window so launch never flashes them.
  await client.call(
    'setExcludedFolders',
    hiddenFolders.excludedFoldersFor(sessionStorageKey(session)),
  );
  event.sender.postMessage(PHOTO_CHANNELS.worker, id, [await client.connect()]);
  sendHiddenStatusToWindow(owner).catch(() => null);
  return { ...folder, session: id } satisfies PhotoRoot;
}

/**
 * Opens a library served by a paired Prism Host for the window asking, handing it a direct
 * `MessagePort` speaking `PhotoBackend` just like `openFolder`.
 */
async function openFromHost(
  event: IpcMainInvokeEvent,
  owner: number,
  { hostId, libraryId }: { hostId: string; libraryId: string },
) {
  await hiddenFolders.ensureLoaded();
  const { host, identityFile, otherHosts, prismVersion } = await getHostLaunchInfo(hostId);
  const { client, session } = openHostLibrary(owner, {
    host,
    identityFile,
    libraryId,
    otherHosts,
    prismVersion,
    rolesHeard: (roles) => {
      rememberRoles(hostId, roles).catch(() => null);
    },
    upgrading: () => sendUpgrading(event.sender, true),
  });
  const addressSync = createHostAddressSync({
    initialHosts: [host, ...otherHosts],
    onSavedHostsChange,
    retainDiscovery: retainDiscoveryForOfflineHost,
    sendAddressUpdates: (updates) => client.updateHostAddresses(updates),
  });
  client.onOfflineChange((offline) => addressSync.setOffline(offline));
  client.onStop(() => addressSync.stop());
  const folder = await client.folder.finally(() => sendUpgrading(event.sender, false));
  await client.call(
    'setExcludedFolders',
    hiddenFolders.excludedFoldersFor(sessionStorageKey(session)),
  );
  event.sender.postMessage(PHOTO_CHANNELS.worker, session.id, [await client.connect()]);
  sendHiddenStatusToWindow(owner).catch(() => null);
  return { ...folder, session: session.id } satisfies PhotoRoot;
}

/** Opens `library` for the window asking, whose web contents' ID is `owner`. */
export function openLibrary(
  event: IpcMainInvokeEvent,
  owner: number,
  library: LastLibrary,
): Promise<PhotoRoot> {
  switch (library.kind) {
    case 'folder': {
      return openFolder(event, owner, library.root);
    }
    case 'host': {
      return openFromHost(event, owner, library);
    }
    // No default
  }
}
