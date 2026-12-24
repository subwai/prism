import { DeviceRow } from '#components/devices/device-row';
import { EmptyState } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import type { PairedDevice } from '@prism/sync';

/** The devices paired with this host, without the ones whose access was revoked. */
export function PairedDevicesCard({
  api,
  devices,
  nowMs,
}: {
  api: HostAppAPI;
  devices: PairedDevice[];
  nowMs: number;
}) {
  const activeDevices = devices.filter((device) => device.revokedAtMs === null);
  return (
    <section className="border-separator bg-fill rounded-card flex flex-col border">
      <div className="border-separator flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="eyebrow">Paired Devices ({activeDevices.length})</h2>
      </div>
      {activeDevices.length === 0 ? (
        <div className="p-6">
          <EmptyState
            title="No paired devices yet"
            description="Open a pairing window above to link a Prism desktop app."
          />
        </div>
      ) : (
        <ul className="divide-separator divide-y">
          {activeDevices.map((device) => (
            <DeviceRow key={device.deviceId} api={api} device={device} nowMs={nowMs} />
          ))}
        </ul>
      )}
    </section>
  );
}
