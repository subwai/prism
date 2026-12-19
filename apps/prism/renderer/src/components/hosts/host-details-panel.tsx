import { ForgetHostSection, HostAddressesForm } from '#components/hosts/host-addresses-form';
import { HostDevicesSection } from '#components/hosts/host-devices-section';
import { OwnerEditsSection } from '#components/hosts/owner-edits-section';
import { OwnerLibraryActions } from '#components/hosts/owner-library-actions';
import { PairingWindowCard } from '#components/hosts/pairing-window-card';
import { WakeHostControl } from '#components/hosts/wake-host-button';
import {
  DEVICE_ROLE_LABELS,
  formatDiskSpace,
  formatHostEndpoint,
  formatShortFingerprint,
  HOST_ROLE_LABELS,
} from '#data/hosts/host-formatting';
import {
  type EditsForOwnerResult,
  type HostStatusResult,
  loadEditsForOwner,
  loadHostStatus,
  loadPairedDevices,
  type PairedDevicesResult,
} from '#data/hosts/host-requests';
import { Badge, Button, LoadingState, Property, PropertyList, Spinner } from '@prism/design-system';
import type { HostStatusInfo, LocalDeviceInfo, SavedHost } from '@prism/shared';
import { CloudOff, FolderOpen, HardDrive, RefreshCw, Wifi } from 'lucide-react';
import { Suspense, use, useState } from 'react';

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

function OnlineHostProperties({
  host,
  libraryId,
  status,
}: {
  host: SavedHost;
  libraryId: string | null;
  status: HostStatusInfo;
}) {
  const libraryText = libraryId
    ? `${host.libraryName ?? libraryId} (${status.libraryOnline ? 'online' : 'offline on host'})`
    : 'Not chosen yet';
  const lanMacAddress = status.lanMacAddress ?? host.lanMacAddress ?? null;
  return (
    <PropertyList>
      <Property name="Library">{libraryText}</Property>
      <Property name="Disk space">
        {status.diskSpace ? formatDiskSpace(status.diskSpace) : 'Unavailable'}
      </Property>
      <Property name="Public address">
        {status.publicAddress ?? host.addresses.public ?? 'Not learned yet'}
      </Property>
      {lanMacAddress && <Property name="LAN MAC">{lanMacAddress}</Property>}
      <Property name="Paired devices">{status.pairedDeviceCount.toLocaleString()}</Property>
      <Property name="Host version">{status.capabilities.prismVersion}</Property>
      <Property name="Pinned key">
        <span title={host.fingerprint}>{formatShortFingerprint(host.fingerprint)}</span>
      </Property>
    </PropertyList>
  );
}

function HostStatusDetails({
  host,
  statusPromise,
  devicesPromise,
  ownerEditsPromise,
  localDevicePromise,
  onPickFolder,
  onRefresh,
  onOpenLibrary,
  openingLibrary,
}: {
  host: SavedHost;
  statusPromise: Promise<HostStatusResult>;
  devicesPromise: Promise<PairedDevicesResult>;
  ownerEditsPromise: Promise<EditsForOwnerResult>;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onPickFolder: () => void;
  onRefresh: () => void;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
  openingLibrary: boolean;
}) {
  const statusResult = use(statusPromise);
  const isOwner = host.role === 'owner';
  const onlineStatus = statusResult.kind === 'online' ? statusResult.status : null;
  const libraryId = onlineStatus?.libraryId ?? host.libraryId;

  return (
    <div className="flex flex-col gap-5">
      <section
        aria-label="Host status"
        className="border-separator bg-fill/40 rounded-card flex flex-col gap-3 border p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {onlineStatus ? (
              <Wifi size={15} className="text-accent shrink-0" aria-hidden />
            ) : (
              <CloudOff size={15} className="text-warning shrink-0" aria-hidden />
            )}
            <span className="font-semibold">{onlineStatus ? 'Online' : 'Offline'}</span>
            {onlineStatus && <Badge>{HOST_ROLE_LABELS[onlineStatus.role]}</Badge>}
            <Badge>{DEVICE_ROLE_LABELS[host.role]}</Badge>
          </div>
          <div className="flex items-center gap-1.5">
            <Button onClick={onRefresh}>
              <RefreshCw />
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

        {onlineStatus ? (
          <OnlineHostProperties host={host} libraryId={libraryId} status={onlineStatus} />
        ) : (
          <div className="flex flex-col gap-2.5">
            <p className="text-label-secondary text-sm">
              Prism could not reach this host (
              {statusResult.kind === 'offline' ? statusResult.error : 'unreachable'}). You can still
              update its custom hostname or browse its cached catalog once opened.
            </p>
            {host.lanMacAddress && <WakeHostControl hostId={host.hostId} />}
          </div>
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

      {isOwner && onlineStatus && (
        <PairingWindowCard
          key={host.hostId}
          hostId={host.hostId}
          initiallyOpen={onlineStatus.pairingOpen}
          onChanged={onRefresh}
        />
      )}

      {isOwner && onlineStatus?.role === 'primary' && (
        <Suspense fallback={<LoadingState label="Loading what waits for an owner…" />}>
          <OwnerEditsSection
            hostId={host.hostId}
            waitingPromise={ownerEditsPromise}
            devicesPromise={devicesPromise}
            onReload={onRefresh}
          />
        </Suspense>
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
 * Starts loading what the panel shows of `host`: its status and devices, and for an owner what
 * waits on it for an owner. Each request turns its failure into data, for Suspense to show.
 */
function loadHostDetails(host: SavedHost) {
  const nothingWaits: EditsForOwnerResult = {
    kind: 'loaded',
    waiting: { edits: [], failedDevices: [] },
  };
  return {
    devices: loadPairedDevices(host.hostId),
    ownerEdits:
      host.role === 'owner' ? loadEditsForOwner(host.hostId) : Promise.resolve(nothingWaits),
    status: loadHostStatus(host.hostId),
  };
}

/** Detail pane for the selected Prism Host inside `LibraryHostsDialog`. */
export function HostDetailsPanel({
  host,
  localDevicePromise,
  onPickFolder,
  onRemoved,
  onOpenLibrary,
  openingLibrary,
}: {
  host: SavedHost;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onPickFolder: () => void;
  onRemoved: () => void;
  onOpenLibrary: (hostId: string, libraryId: string) => void;
  openingLibrary: boolean;
}) {
  const [requests, setRequests] = useState(() => loadHostDetails(host));

  function refresh() {
    setRequests(loadHostDetails(host));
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
          ownerEditsPromise={requests.ownerEdits}
          localDevicePromise={localDevicePromise}
          onPickFolder={onPickFolder}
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
