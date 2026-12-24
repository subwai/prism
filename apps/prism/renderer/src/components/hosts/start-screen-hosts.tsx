import { ChooseLibraryFolderDialog } from '#components/hosts/choose-library-folder-dialog';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import { PairHostDialog } from '#components/hosts/pairing/pair-host-dialog';
import { NearbyHostList, SavedHostList } from '#components/hosts/start-screen-host-lists';
import { loadLocalDevice } from '#data/hosts/host-requests';
import { useDiscoveredHosts, useSavedHosts } from '#data/hosts/host-stores';
import { primariesToMirror } from '#data/hosts/mirror-choices';
import { Button } from '@prism/design-system';
import type { DiscoveredHost, SavedHost, SetHostLibraryRootResult } from '@prism/shared';
import { Globe, Settings2 } from 'lucide-react';
import { startTransition, useMemo, useState } from 'react';
import { useFetcher } from 'react-router';

type ActiveModal =
  | { kind: 'none' }
  | { kind: 'pair'; host: DiscoveredHost | null }
  | { kind: 'folder-picker'; host: SavedHost }
  | { kind: 'manage'; hostId: string | null };

/**
 * Start-screen section for Prism Hosts: lists saved paired hosts, discovers nearby hosts over
 * mDNS while mounted, offers manual connection by address, and guides first-time owners into the
 * host disk folder picker.
 */
export function StartScreenHosts() {
  const open = useFetcher({ key: 'open-library' });
  const opening = open.state !== 'idle';
  const { hosts: savedHosts } = useSavedHosts();
  const discoveredHosts = useDiscoveredHosts(true);
  const [modal, setModal] = useState<ActiveModal>({ kind: 'none' });
  const [notice, setNotice] = useState<string | null>(null);
  const localDevicePromise = useMemo(() => loadLocalDevice(), []);

  const savedHostIds = new Set(savedHosts.map((host) => host.hostId));
  const nearbyUnpaired = discoveredHosts.filter(
    (host) => !host.paired && !savedHostIds.has(host.hostId),
  );

  /**
   * The modal in which an owner gives `host` a library: its folder picker, or, once there is a
   * primary it could mirror instead, the dialog that offers both.
   */
  function modalForGivingLibrary(host: SavedHost): ActiveModal {
    return primariesToMirror(savedHosts, host.hostId).length > 0
      ? { hostId: host.hostId, kind: 'manage' }
      : { host, kind: 'folder-picker' };
  }

  function openHostLibrary(hostId: string, libraryId: string) {
    setNotice(null);
    open
      .submit({ hostId, intent: 'open-host', libraryId }, { action: '/library', method: 'post' })
      .catch(() => null);
  }

  function handleSavedHostClick(host: SavedHost) {
    setNotice(null);
    if (host.libraryId) {
      openHostLibrary(host.hostId, host.libraryId);
      return;
    }
    if (host.role === 'owner') {
      startTransition(() => setModal(modalForGivingLibrary(host)));
      return;
    }
    setNotice(
      `${host.displayName} does not have a library folder yet. Ask an owner to choose one.`,
    );
  }

  function handlePaired(host: SavedHost) {
    setNotice(null);
    if (host.libraryId) {
      setModal({ kind: 'none' });
      openHostLibrary(host.hostId, host.libraryId);
      return;
    }
    if (host.role === 'owner') {
      startTransition(() => setModal(modalForGivingLibrary(host)));
      return;
    }
    setModal({ kind: 'none' });
    setNotice(`Paired with ${host.displayName}. Waiting for an owner to choose a library folder.`);
  }

  function handleFolderSelected(result: SetHostLibraryRootResult) {
    setModal({ kind: 'none' });
    openHostLibrary(result.hostId, result.libraryId);
  }

  return (
    <section
      aria-label="Prism Hosts"
      className="border-separator mt-8 flex w-full max-w-md flex-col gap-4 border-t pt-6"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="eyebrow">Prism Hosts</h2>
        <div className="flex items-center gap-1">
          <Button onClick={() => startTransition(() => setModal({ host: null, kind: 'pair' }))}>
            <Globe />
            Connect by address…
          </Button>
          {savedHosts.length > 0 && (
            <Button
              onClick={() => startTransition(() => setModal({ hostId: null, kind: 'manage' }))}
            >
              <Settings2 />
              Manage hosts
            </Button>
          )}
        </div>
      </div>

      {savedHosts.length > 0 && (
        <SavedHostList hosts={savedHosts} opening={opening} onOpen={handleSavedHostClick} />
      )}

      {nearbyUnpaired.length > 0 && (
        <NearbyHostList
          hosts={nearbyUnpaired}
          onPair={(host) => startTransition(() => setModal({ host, kind: 'pair' }))}
        />
      )}

      {savedHosts.length === 0 && nearbyUnpaired.length === 0 && (
        <p className="text-label-tertiary text-center text-xs">
          Looking for Prism Hosts on your local network, or connect by address to pair remotely.
        </p>
      )}

      {notice && (
        <p role="status" className="text-label-secondary text-center text-sm">
          {notice}
        </p>
      )}

      {modal.kind === 'pair' && (
        <PairHostDialog
          initialHost={modal.host}
          localDevicePromise={localDevicePromise}
          onPaired={handlePaired}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'folder-picker' && (
        <ChooseLibraryFolderDialog
          host={modal.host}
          onSelected={handleFolderSelected}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'manage' && (
        <LibraryHostsDialog
          initialHostId={modal.hostId}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
    </section>
  );
}
