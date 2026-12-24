import {
  ForgetHostSection,
  HostAddressesForm,
} from '#components/hosts/details/host-addresses-form';
import {
  HostStatusHeading,
  HostStatusProblem,
  OnlineHostProperties,
} from '#components/hosts/details/host-status-summary';
import { OwnerLibraryActions } from '#components/hosts/details/owner-library-actions';
import { HostDevicesSection } from '#components/hosts/devices/host-devices-section';
import { PairingWindowCard } from '#components/hosts/devices/pairing-window-card';
import { MirrorSection } from '#components/hosts/roles/mirror-section';
import { formatHostEndpoint } from '#data/hosts/host-formatting';
import {
  type HostAnswer,
  loadHostStatus,
  loadMirrorStatus,
  loadPairedDevices,
} from '#data/hosts/host-requests';
import { Badge, Button, LoadingState, Spinner } from '@prism/design-system';
import {
  DEVICE_ROLE_LABELS,
  HOST_ROLE_LABELS,
  type HostStatusResult,
  type LocalDeviceInfo,
  type MirrorStatus,
  type PairedDeviceInfo,
  type SavedHost,
} from '@prism/shared';
import { FolderOpen, HardDrive, RefreshCw } from 'lucide-react';
import { Suspense, use, useState, useTransition } from 'react';

function HostStatusAction({
  host,
  isOnline,
  libraryId,
  openingLibrary,
  onOpenLibrary,
  onPickFolder,
}: {
  host: SavedHost;
  isOnline: boolean;
  libraryId: string | null;
  openingLibrary: boolean;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
  onPickFolder: () => void;
}) {
  if (libraryId) {
    return (
      <Button
        variant="primary"
        disabled={openingLibrary}
        onClick={() => onOpenLibrary(host.hostId, libraryId)}
      >
        {openingLibrary ? <Spinner /> : <FolderOpen />}
        {openingLibrary ? 'Opening…' : 'Open library'}
      </Button>
    );
  }
  if (host.role === 'owner' && isOnline) {
    return (
      <Button variant="primary" onClick={onPickFolder}>
        <HardDrive />
        Choose library folder…
      </Button>
    );
  }
  return null;
}

function HostStatusDetails({
  host,
  statusPromise,
  devicesPromise,
  mirrorPromise,
  localDevicePromise,
  onPickFolder,
  onPairAgain,
  isRefreshing,
  onRefresh,
  onOpenLibrary,
  openingLibrary,
}: {
  host: SavedHost;
  statusPromise: Promise<HostStatusResult>;
  devicesPromise: Promise<HostAnswer<PairedDeviceInfo[]>>;
  mirrorPromise: Promise<HostAnswer<MirrorStatus>>;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onPickFolder: () => void;
  onPairAgain: () => void;
  /** Whether newer details are on their way, while these still show. */
  isRefreshing: boolean;
  onRefresh: () => void;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
  openingLibrary: boolean;
}) {
  const statusResult = use(statusPromise);
  const isOwner = host.role === 'owner';
  const onlineStatus = statusResult.kind === 'online' ? statusResult.status : null;
  const libraryId = onlineStatus?.libraryId ?? host.libraryId;

  return (
    // Nothing here can be clicked during a refresh: it may follow an edit, such as revoking a
    // device, and until it ends the controls still show the host as it was before that edit.
    <div className="flex flex-col gap-5" inert={isRefreshing}>
      <section
        aria-label="Host status"
        className="border-separator bg-fill/40 rounded-card flex flex-col gap-3 border p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HostStatusHeading kind={statusResult.kind} />
            {onlineStatus && <Badge>{HOST_ROLE_LABELS[onlineStatus.role]}</Badge>}
            <Badge>{DEVICE_ROLE_LABELS[host.role]}</Badge>
          </div>
          <div className="flex items-center gap-1.5">
            <Button onClick={onRefresh}>
              {isRefreshing ? <Spinner /> : <RefreshCw />}
              Refresh
            </Button>
            <HostStatusAction
              host={host}
              isOnline={onlineStatus !== null}
              libraryId={libraryId}
              openingLibrary={openingLibrary}
              onOpenLibrary={onOpenLibrary}
              onPickFolder={onPickFolder}
            />
          </div>
        </div>

        {statusResult.kind === 'online' ? (
          <OnlineHostProperties host={host} libraryId={libraryId} status={statusResult.status} />
        ) : (
          <HostStatusProblem host={host} result={statusResult} onPairAgain={onPairAgain} />
        )}

        {isOwner && onlineStatus && (
          <OwnerLibraryActions
            host={host}
            libraryId={libraryId}
            status={onlineStatus}
            onPickFolder={onPickFolder}
            onRefresh={onRefresh}
          />
        )}
      </section>

      {onlineStatus?.role === 'mirror' && (
        <Suspense fallback={<LoadingState label="Checking the copy…" />}>
          <MirrorSection host={host} mirrorPromise={mirrorPromise} onReload={onRefresh} />
        </Suspense>
      )}

      {isOwner && onlineStatus && (
        <PairingWindowCard
          key={host.hostId}
          hostId={host.hostId}
          initiallyOpen={onlineStatus.pairingOpen}
          onChanged={onRefresh}
        />
      )}

      {onlineStatus && (
        <Suspense fallback={<LoadingState label="Loading paired devices…" />}>
          <HostDevicesSection
            hostId={host.hostId}
            canManage={isOwner}
            devicesPromise={devicesPromise}
            localDevicePromise={localDevicePromise}
            onReload={onRefresh}
          />
        </Suspense>
      )}
    </div>
  );
}

/**
 * Starts loading what the panel shows of `host`: its status and devices, and how its copy is
 * doing if it is a mirror. Each request turns its failure into data, for Suspense to show; a host
 * that isn't a mirror only fails that one request.
 */
function loadHostDetails(host: SavedHost) {
  return {
    devices: loadPairedDevices(host.hostId),
    mirror: loadMirrorStatus(host.hostId),
    status: loadHostStatus(host.hostId),
  };
}

/** Detail pane for the selected Prism Host inside `LibraryHostsDialog`. */
export function HostDetailsPanel({
  host,
  localDevicePromise,
  onPickFolder,
  onPairAgain,
  onRemoved,
  onOpenLibrary,
  openingLibrary,
}: {
  host: SavedHost;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onPickFolder: () => void;
  onPairAgain: () => void;
  onRemoved: () => void;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
  openingLibrary: boolean;
}) {
  const [requests, setRequests] = useState(() => loadHostDetails(host));
  const [isRefreshing, startRefresh] = useTransition();

  // As a transition, a refresh keeps the current details on screen until the new ones have loaded.
  // Otherwise the loading message would replace them, and everything below would jump.
  function refresh() {
    startRefresh(() => setRequests(loadHostDetails(host)));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
      <div className="min-w-0">
        <h3 className="truncate text-lg font-semibold">{host.displayName}</h3>
        <p className="text-label-secondary text-sm">{formatHostEndpoint(host)}</p>
      </div>

      <Suspense fallback={<LoadingState label={`Checking ${host.displayName}…`} />}>
        <HostStatusDetails
          host={host}
          statusPromise={requests.status}
          devicesPromise={requests.devices}
          mirrorPromise={requests.mirror}
          localDevicePromise={localDevicePromise}
          onPickFolder={onPickFolder}
          onPairAgain={onPairAgain}
          isRefreshing={isRefreshing}
          onRefresh={refresh}
          onOpenLibrary={onOpenLibrary}
          openingLibrary={openingLibrary}
        />
      </Suspense>

      <HostAddressesForm key={host.hostId} host={host} onSaved={refresh} />
      <ForgetHostSection host={host} onRemoved={onRemoved} />
    </div>
  );
}
