import { DeviceRow } from '#components/hosts/devices/device-row';
import { ErrorNotice } from '#components/hosts/error-notice';
import type { HostAnswer } from '#data/hosts/host-requests';
import { useHostChange } from '#data/hosts/use-host-change';
import { Button, EmptyState } from '@prism/design-system';
import type { LocalDeviceInfo, PairedDeviceInfo } from '@prism/shared';
import { RefreshCw } from 'lucide-react';
import { use } from 'react';

/** Lists devices paired with a Prism Host and exposes owner rename/role/revoke controls. */
export function HostDevicesSection({
  hostId,
  canManage,
  devicesPromise,
  localDevicePromise,
  onReload,
}: {
  hostId: string;
  canManage: boolean;
  devicesPromise: Promise<HostAnswer<PairedDeviceInfo[]>>;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onReload: () => void;
}) {
  const result = use(devicesPromise);
  const localDevice = use(localDevicePromise);
  const { busy, error, run } = useHostChange();

  if (result.kind === 'failed') {
    return (
      <section aria-label="Paired devices" className="border-separator rounded-card border p-4">
        <EmptyState
          title="Could not load paired devices"
          description={result.error}
          action={
            <Button onClick={onReload}>
              <RefreshCw />
              Try again
            </Button>
          }
        />
      </section>
    );
  }

  async function changeDevice(change: () => Promise<unknown>): Promise<boolean> {
    const worked = await run(change);
    if (worked) {
      onReload();
    }
    return worked;
  }

  const activeDevices = result.value.filter((device) => device.revokedAtMs === null);

  return (
    <section aria-label="Paired devices" className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-md font-semibold">Paired devices</h3>
        <span className="text-label-secondary text-xs">{activeDevices.length} active</span>
      </div>

      {error && <ErrorNotice>{error}</ErrorNotice>}

      {activeDevices.length === 0 ? (
        <div className="border-separator text-label-secondary rounded-card border px-4 py-5 text-center text-sm">
          No paired devices reported.
        </div>
      ) : (
        <ul className="border-separator divide-separator rounded-card divide-y border">
          {activeDevices.map((device) => (
            <DeviceRow
              key={device.deviceId}
              hostId={hostId}
              device={device}
              isCurrentDevice={localDevice?.deviceId === device.deviceId}
              canManage={canManage}
              busy={busy}
              onChange={changeDevice}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
