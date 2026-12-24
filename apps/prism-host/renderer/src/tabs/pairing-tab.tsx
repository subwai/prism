import { PairedDevicesCard } from '#components/devices/paired-devices-card';
import { PairingWindowCard } from '#components/devices/pairing-window-card';
import { ResetOwnershipCard } from '#components/devices/reset-ownership-card';
import { useCurrentSecond } from '#host-state-store';
import { EmptyState } from '@prism/design-system';
import type { HostAppAPI, HostAppState } from '@prism/host-ipc';

interface PairingTabProps {
  api: HostAppAPI;
  state: HostAppState;
}

/** Tab 2: the pairing window and its code, the paired devices, and resetting ownership. */
export function PairingTab({ api, state }: PairingTabProps) {
  const status = state.connection.kind === 'connected' ? state.connection.status : null;
  const pairingWindow = status?.pairingWindow ?? null;
  const nowMs = useCurrentSecond(pairingWindow !== null);

  if (!status) {
    return (
      <div className="border-separator bg-fill rounded-card border p-8">
        <EmptyState
          title="Host disconnected"
          description="Connect to Prism Host to manage pairing and devices."
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <PairingWindowCard api={api} nowMs={nowMs} pairingWindow={pairingWindow} />
      <PairedDevicesCard api={api} devices={status.devices} nowMs={nowMs} />
      <ResetOwnershipCard api={api} />
    </div>
  );
}
