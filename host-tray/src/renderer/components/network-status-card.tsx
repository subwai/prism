import { formatRemoteReachability, type ReachabilitySummary } from '#renderer/format';
import { Badge, Property, PropertyList } from '@prism/design-system';
import type { HostControlStatus } from '@prism/host/control';
import { Globe } from 'lucide-react';

function badgeToneClass(tone: ReachabilitySummary['tone']): string {
  switch (tone) {
    case 'accent': {
      return 'border-accent/50 text-accent';
    }
    case 'warning': {
      return 'border-warning-border bg-warning-fill text-warning';
    }
    case 'neutral': {
      return '';
    }
    // No default
  }
}

/** Displays LAN addresses, public address, and automatic router reachability status. */
export function NetworkStatusCard({ status }: { status: HostControlStatus }) {
  const reachability = formatRemoteReachability(status.remoteReachability, status.publicAddress);
  const lanList =
    status.lanAddresses.length > 0
      ? status.lanAddresses.map((addr) => `${addr}:${status.address.port}`).join(', ')
      : `127.0.0.1:${status.address.port}`;

  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-2.5 border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Globe size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Network &amp; Remote Access</h2>
        </div>
        <Badge className={badgeToneClass(reachability.tone)}>{reachability.badge}</Badge>
      </div>
      <PropertyList>
        <Property name="LAN addresses">{lanList}</Property>
        {status.lanMacAddress && (
          <Property name="LAN MAC address">
            <span className="font-mono select-text">{status.lanMacAddress}</span>
          </Property>
        )}
        <Property name="Public address">{status.publicAddress ?? 'None'}</Property>
        <Property name="Remote status">{reachability.detail}</Property>
      </PropertyList>
    </section>
  );
}
