import { ChooseLibraryFolderDialog } from '#components/hosts/choose-library-folder-dialog';
import { HostDetailsPanel } from '#components/hosts/details/host-details-panel';
import { PairHostDialog } from '#components/hosts/pairing/pair-host-dialog';
import {
  DEVICE_ROLE_LABELS,
  type PairingTarget,
  pairingTargetForSavedHost,
} from '#data/hosts/host-formatting';
import { loadLocalDevice } from '#data/hosts/host-requests';
import { useSavedHosts } from '#data/hosts/host-stores';
import { primariesToMirror } from '#data/hosts/mirror-choices';
import {
  Badge,
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  EmptyState,
  LoadingState,
} from '@prism/design-system';
import type { SavedHost, SetHostLibraryRootResult } from '@prism/shared';
import { Plus, Server } from 'lucide-react';
import { startTransition, useId, useMemo, useState } from 'react';
import { useFetcher } from 'react-router';

function HostListContent({
  hosts,
  loaded,
  selectedHost,
  localDevicePromise,
  openingLibrary,
  onSelect,
  onPair,
  onPairAgain,
  onPickFolder,
  onRemoved,
  onOpenLibrary,
}: {
  hosts: SavedHost[];
  loaded: boolean;
  selectedHost: SavedHost | null;
  localDevicePromise: ReturnType<typeof loadLocalDevice>;
  openingLibrary: boolean;
  onSelect: (hostId: string) => void;
  onPair: () => void;
  onPairAgain: (host: SavedHost) => void;
  onPickFolder: (host: SavedHost) => void;
  onRemoved: () => void;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
}) {
  if (!loaded) {
    return <LoadingState label="Loading saved hosts…" />;
  }
  if (hosts.length === 0) {
    return (
      <EmptyState
        icon={<Server size={30} strokeWidth={1} />}
        title="No Prism Hosts paired yet"
        description="Pair with a Prism Host on your network or by address to browse your library from anywhere."
        action={
          <Button variant="primary" onClick={onPair}>
            <Plus />
            Pair a host
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label="Saved Prism Hosts"
        className="border-separator flex w-60 shrink-0 flex-col overflow-auto border-r p-2"
      >
        <ul className="flex flex-col gap-1">
          {hosts.map((host) => {
            const active = selectedHost?.hostId === host.hostId;
            return (
              <li key={host.hostId}>
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSelect(host.hostId)}
                  className="hover:bg-fill aria-current:bg-fill-selected rounded-control flex w-full flex-col gap-1 px-3 py-2 text-left transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Server size={14} className="text-label-secondary shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{host.displayName}</span>
                    <Badge>{DEVICE_ROLE_LABELS[host.role]}</Badge>
                  </div>
                  <span className="text-label-secondary truncate pl-5.5 text-xs">
                    {host.libraryName ??
                      (host.libraryId ? 'Library ready' : 'No library folder yet')}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {selectedHost && (
        <HostDetailsPanel
          // Pairing the same host again gives it a new pairing time. The new key makes the
          // panel load its status afresh, rather than keep showing the refusal from before.
          key={`${selectedHost.hostId}:${selectedHost.pairedAtMs}`}
          host={selectedHost}
          localDevicePromise={localDevicePromise}
          onPickFolder={() => onPickFolder(selectedHost)}
          onPairAgain={() => onPairAgain(selectedHost)}
          onRemoved={onRemoved}
          onOpenLibrary={onOpenLibrary}
          openingLibrary={openingLibrary}
        />
      )}
    </div>
  );
}

/**
 * `Library hosts` management dialog, accessible from the start screen and from an open library's
 * chrome. Shows live host status, custom remote hostnames, and owner controls for library root
 * selection, pairing windows, and paired devices.
 */
export function LibraryHostsDialog({
  initialHostId = null,
  onClose,
}: {
  initialHostId?: string | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const { hosts, loaded } = useSavedHosts();
  const open = useFetcher({ key: 'open-library' });
  const [selectedId, setSelectedId] = useState<string | null>(initialHostId);
  // `null` while closed; `{ target: null }` pairs a new host, chosen in the dialog.
  const [pairing, setPairing] = useState<{ target: PairingTarget | null } | null>(null);
  const [folderPickerHost, setFolderPickerHost] = useState<SavedHost | null>(null);
  const localDevicePromise = useMemo(() => loadLocalDevice(), []);

  const selectedHost =
    (selectedId && hosts.find((host) => host.hostId === selectedId)) || hosts[0] || null;

  function openHostLibrary(hostId: string, libraryId: string) {
    onClose();
    open
      .submit({ hostId, intent: 'open-host', libraryId }, { action: '/library', method: 'post' })
      .catch(() => null);
  }

  function handlePaired(host: SavedHost) {
    setPairing(null);
    setSelectedId(host.hostId);
    // Once there is a primary, a new host may be meant as its mirror: the panel offers both.
    const mayMirror = primariesToMirror(hosts, host.hostId).length > 0;
    if (host.role === 'owner' && host.libraryId === null && !mayMirror) {
      startTransition(() => setFolderPickerHost(host));
    }
  }

  function handleFolderSelected(result: SetHostLibraryRootResult) {
    setFolderPickerHost(null);
    openHostLibrary(result.hostId, result.libraryId);
  }

  return (
    <>
      <Dialog labelledBy={titleId} onClose={onClose} size="large">
        <div className="border-separator flex shrink-0 items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex flex-col gap-0.5">
            <DialogTitle id={titleId}>Library hosts</DialogTitle>
            <p className="text-label-secondary text-sm">
              Manage paired Prism Hosts, remote hostnames, and device access.
            </p>
          </div>
          <Button onClick={() => startTransition(() => setPairing({ target: null }))}>
            <Plus />
            Pair a host
          </Button>
        </div>

        <HostListContent
          hosts={hosts}
          loaded={loaded}
          selectedHost={selectedHost}
          localDevicePromise={localDevicePromise}
          openingLibrary={open.state !== 'idle'}
          onSelect={setSelectedId}
          onPair={() => startTransition(() => setPairing({ target: null }))}
          onPairAgain={(host) =>
            startTransition(() => setPairing({ target: pairingTargetForSavedHost(host) }))
          }
          onPickFolder={(host) => startTransition(() => setFolderPickerHost(host))}
          onRemoved={() => setSelectedId(null)}
          onOpenLibrary={openHostLibrary}
        />

        <div className="border-separator shrink-0 border-t px-5 py-3">
          <DialogFooter>
            <Button onClick={onClose}>Done</Button>
          </DialogFooter>
        </div>
      </Dialog>

      {pairing && (
        <PairHostDialog
          initialHost={pairing.target}
          localDevicePromise={localDevicePromise}
          onPaired={handlePaired}
          onClose={() => setPairing(null)}
        />
      )}
      {folderPickerHost && (
        <ChooseLibraryFolderDialog
          host={folderPickerHost}
          onSelected={handleFolderSelected}
          onClose={() => setFolderPickerHost(null)}
        />
      )}
    </>
  );
}
