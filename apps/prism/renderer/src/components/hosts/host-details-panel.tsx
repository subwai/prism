import { ForgetHostSection, HostAddressesForm } from '#components/hosts/host-addresses-form';
import { HostDevicesSection } from '#components/hosts/host-devices-section';
import { HostStatusHeading, HostStatusProblem } from '#components/hosts/host-status-summary';
import { MirrorSection } from '#components/hosts/mirror-section';
import { OwnerEditsSection } from '#components/hosts/owner-edits-section';
import { OwnerLibraryActions } from '#components/hosts/owner-library-actions';
import { PairingWindowCard } from '#components/hosts/pairing-window-card';
import {
  DEVICE_ROLE_LABELS,
  formatDiskSpace,
  formatHostEndpoint,
  HOST_ROLE_LABELS,
} from '#data/hosts/host-formatting';
import {
  type EditsForOwnerResult,
  loadEditsForOwner,
  loadHostStatus,
  loadMirrorStatus,
  loadPairedDevices,
  type MirrorStatusResult,
  type PairedDevicesResult,
} from '#data/hosts/host-requests';
import { Badge, Button, LoadingState, Property, PropertyList, Spinner } from '@prism/design-system';
import {
  formatShortFingerprint,
  type HostStatusInfo,
  type HostStatusResult,
  type LocalDeviceInfo,
  type SavedHost,
} from '@prism/shared';
import { FolderOpen, HardDrive, RefreshCw } from 'lucide-react';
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
  mirrorPromise,
  localDevicePromise,
  onPickFolder,
  onPairAgain,
  onRefresh,
  onOpenLibrary,
  openingLibrary,
}: {
  host: SavedHost;
  statusPromise: Promise<HostStatusResult>;
  devicesPromise: Promise<PairedDevicesResult>;
  ownerEditsPromise: Promise<EditsForOwnerResult>;
  mirrorPromise: Promise<MirrorStatusResult>;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onPickFolder: () => void;
  onPairAgain: () => void;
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
            <HostStatusHeading kind={statusResult.kind} />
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
          <MirrorSection
            hostId={host.hostId}
            isOwner={isOwner}
            mirrorPromise={mirrorPromise}
            onReload={onRefresh}
          />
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
 * Starts loading what the panel shows of `host`: its status and devices, how its copy is
 * doing if it is a mirror, and for an owner what waits on it for an owner. Each request turns its
 * failure into data, for Suspense to show; a host that isn't a mirror only fails that one request.
 */
function loadHostDetails(host: SavedHost) {
  const nothingWaits: EditsForOwnerResult = {
    kind: 'loaded',
    waiting: { edits: [], failedDevices: [] },
  };
  return {
    devices: loadPairedDevices(host.hostId),
    mirror: loadMirrorStatus(host.hostId),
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
          mirrorPromise={requests.mirror}
          localDevicePromise={localDevicePromise}
          onPickFolder={onPickFolder}
          onPairAgain={onPairAgain}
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
