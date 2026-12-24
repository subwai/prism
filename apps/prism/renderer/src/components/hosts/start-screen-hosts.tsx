import { ChooseLibraryFolderDialog } from '#components/hosts/choose-library-folder-dialog';
import { LibraryHostsDialog } from '#components/hosts/library-hosts-dialog';
import { PairHostDialog } from '#components/hosts/pair-host-dialog';
import { DEVICE_ROLE_LABELS, formatHostEndpoint } from '#data/hosts/host-formatting';
import { useDiscoveredHosts, useSavedHosts } from '#data/hosts/host-stores';
import { primariesToMirror } from '#data/hosts/mirror-choices';
import { Badge, Button, Spinner } from '@prism/design-system';
import {
  type DiscoveredHost,
  formatAddressWithPort,
  type SavedHost,
  type SetHostLibraryRootResult,
} from '@prism/shared';
import { Globe, HardDrive, Server, Settings2, Wifi } from 'lucide-react';
import { useState } from 'react';
import { useFetcher } from 'react-router';

type ActiveModal =
  | { kind: 'none' }
  | { kind: 'pair'; host: DiscoveredHost | null }
  | { kind: 'folder-picker'; host: SavedHost }
  | { kind: 'manage'; hostId: string | null };

function savedHostSubtitle(host: SavedHost): string {
  if (host.libraryId) {
    return `${host.libraryName ?? 'Library'} · ${formatHostEndpoint(host)}`;
  }
  return host.role === 'owner'
    ? 'Choose a library folder to get started'
    : 'Waiting for owner to choose a library folder';
}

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
      setModal(modalForGivingLibrary(host));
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
      setModal(modalForGivingLibrary(host));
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
          <Button onClick={() => setModal({ host: null, kind: 'pair' })}>
            <Globe />
            Connect by address…
          </Button>
          {savedHosts.length > 0 && (
            <Button onClick={() => setModal({ hostId: null, kind: 'manage' })}>
              <Settings2 />
              Manage hosts
            </Button>
          )}
        </div>
      </div>

      {savedHosts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-label-secondary text-xs font-medium">Saved hosts</h3>
          <ul className="border-separator divide-separator rounded-card divide-y border">
            {savedHosts.map((host) => (
              <li key={host.hostId} className="flex items-center">
                <button
                  type="button"
                  disabled={opening}
                  onClick={() => handleSavedHostClick(host)}
                  className="hover:bg-fill flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors"
                >
                  {host.libraryId ? (
                    <Server size={15} className="text-label-secondary shrink-0" aria-hidden />
                  ) : (
                    <HardDrive size={15} className="text-accent shrink-0" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{host.displayName}</span>
                      <Badge>{DEVICE_ROLE_LABELS[host.role]}</Badge>
                    </span>
                    <span className="text-label-secondary block truncate text-xs">
                      {savedHostSubtitle(host)}
                    </span>
                  </span>
                  {opening && <Spinner />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {nearbyUnpaired.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-label-secondary text-xs font-medium">Found on your network</h3>
          <ul className="border-separator divide-separator rounded-card divide-y border">
            {nearbyUnpaired.map((host) => (
              <li key={host.hostId} className="flex items-center gap-2.5 px-3.5 py-2.5">
                <Wifi size={15} className="text-label-secondary shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{host.displayName}</div>
                  <div className="text-label-secondary truncate text-xs">
                    {formatAddressWithPort(host.address, host.port)}
                  </div>
                </div>
                <Button onClick={() => setModal({ host, kind: 'pair' })}>Pair…</Button>
              </li>
            ))}
          </ul>
        </div>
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
