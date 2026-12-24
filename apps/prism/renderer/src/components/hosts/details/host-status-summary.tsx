import { WakeHostControl } from '#components/hosts/wake-host-button';
import { formatDiskSpace } from '#data/hosts/host-formatting';
import { Button, Property, PropertyList } from '@prism/design-system';
import {
  formatShortFingerprint,
  type HostStatusInfo,
  type HostStatusResult,
  type SavedHost,
} from '@prism/shared';
import { CloudOff, KeyRound, Link2, Wifi } from 'lucide-react';

/** The heading word for each status a host can be in. */
const STATUS_LABELS: Record<HostStatusResult['kind'], string> = {
  'different-host': 'Different host',
  failed: 'Error',
  'not-paired': 'Not paired',
  online: 'Online',
  unreachable: 'Offline',
};

function StatusIcon({ kind }: { kind: HostStatusResult['kind'] }) {
  switch (kind) {
    case 'online': {
      return <Wifi size={15} className="text-accent shrink-0" aria-hidden />;
    }
    case 'unreachable':
    case 'failed': {
      return <CloudOff size={15} className="text-warning shrink-0" aria-hidden />;
    }
    case 'not-paired':
    case 'different-host': {
      return <KeyRound size={15} className="text-warning shrink-0" aria-hidden />;
    }
    // No default
  }
}

/** The icon and word that head the host's status, such as "Online" or "Not paired". */
export function HostStatusHeading({ kind }: { kind: HostStatusResult['kind'] }) {
  return (
    <>
      <StatusIcon kind={kind} />
      <span className="font-semibold">{STATUS_LABELS[kind]}</span>
    </>
  );
}

/** What an online host says about itself, such as its library, disk space and version. */
export function OnlineHostProperties({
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

function PairAgainButton({ onPairAgain }: { onPairAgain: () => void }) {
  return (
    <div>
      <Button onClick={onPairAgain}>
        <Link2 />
        Pair again
      </Button>
    </div>
  );
}

/**
 * Says why the host's status could not be read and what to do. Only a host that didn't answer
 * gets Wake: one that answered and refused this computer is awake, and needs pairing again.
 */
export function HostStatusProblem({
  host,
  result,
  onPairAgain,
}: {
  host: SavedHost;
  result: Exclude<HostStatusResult, { kind: 'online' }>;
  onPairAgain: () => void;
}) {
  switch (result.kind) {
    case 'unreachable': {
      return (
        <div className="flex flex-col gap-2.5">
          <p className="text-label-secondary text-sm">
            Prism could not reach this host ({result.error}). You can still update its custom
            hostname or browse its cached catalog once opened.
          </p>
          {host.lanMacAddress && <WakeHostControl hostId={host.hostId} />}
        </div>
      );
    }
    case 'not-paired': {
      return (
        <div className="flex flex-col gap-2.5">
          <p className="text-label-secondary text-sm">
            This host answered but no longer accepts this computer. Its access may have been
            revoked, or the host was reset. Pair again with a new code from Prism Host or from an
            owner device.
          </p>
          <PairAgainButton onPairAgain={onPairAgain} />
        </div>
      );
    }
    case 'different-host': {
      return (
        <div className="flex flex-col gap-2.5">
          <p className="text-label-secondary text-sm">
            A different Prism Host answered at this address. The host may have been set up again, or
            another copy of Prism Host is running there with data of its own. Pair again if this is
            the host you want.
          </p>
          <PairAgainButton onPairAgain={onPairAgain} />
        </div>
      );
    }
    case 'failed': {
      return (
        <p className="text-label-secondary text-sm">
          The host answered with an error: {result.error}
        </p>
      );
    }
    // No default
  }
}
