import { useMinuteClock } from '#data/activity/activity-store';
import {
  DEVICE_ROLE_LABELS,
  formatHostActionError,
  formatShortFingerprint,
} from '#data/hosts/host-formatting';
import type { PairedDevicesResult } from '#data/hosts/host-requests';
import { timeAgo } from '#data/time-ago';
import { Badge, Button, EmptyState, Select, Spinner, TextField } from '@prism/design-system';
import {
  DEVICE_ROLES,
  type DeviceRole,
  errorMessage,
  type LocalDeviceInfo,
  type PairedDeviceInfo,
} from '@prism/shared';
import { Laptop, Pencil, RefreshCw, ShieldOff } from 'lucide-react';
import { type FormEvent, use, useState } from 'react';

const ROLE_OPTIONS = DEVICE_ROLES.map((role) => ({
  label: DEVICE_ROLE_LABELS[role],
  value: role,
}));

function DeviceRow({
  hostId,
  device,
  isCurrentDevice,
  canManage,
  onMutated,
  onError,
}: {
  hostId: string;
  device: PairedDeviceInfo;
  isCurrentDevice: boolean;
  canManage: boolean;
  onMutated: () => void;
  onError: (message: string | null) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(device.name);
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);
  const [busy, setBusy] = useState(false);

  const isRevoked = device.revokedAtMs !== null;

  async function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) {
      return;
    }
    setBusy(true);
    onError(null);
    try {
      await globalThis.app.hosts.renameDevice({ deviceId: device.deviceId, hostId, name: trimmed });
      setRenaming(false);
      onMutated();
    } catch (error) {
      onError(formatHostActionError(errorMessage(error)));
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(nextRole: DeviceRole) {
    if (nextRole === device.role) {
      return;
    }
    setBusy(true);
    onError(null);
    try {
      await globalThis.app.hosts.updateDeviceRole({
        deviceId: device.deviceId,
        hostId,
        role: nextRole,
      });
      onMutated();
    } catch (error) {
      onError(formatHostActionError(errorMessage(error)));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRevoke() {
    setBusy(true);
    onError(null);
    try {
      await globalThis.app.hosts.revokeDevice({ deviceId: device.deviceId, hostId });
      setConfirmingRevoke(false);
      onMutated();
    } catch (error) {
      onError(formatHostActionError(errorMessage(error)));
      setConfirmingRevoke(false);
    } finally {
      setBusy(false);
    }
  }

  const now = useMinuteClock();
  const seenText = device.lastSeenMs
    ? `Last seen ${timeAgo(device.lastSeenMs, now)}`
    : 'Never connected';

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Laptop size={15} className="text-label-secondary shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium">{device.name}</span>
            {isCurrentDevice && <Badge>This device</Badge>}
            {isRevoked && <Badge className="border-danger-border text-danger">Revoked</Badge>}
          </div>
          <div className="text-label-secondary flex flex-wrap items-center gap-x-2 text-xs">
            <span>{seenText}</span>
            <span>·</span>
            <span title={device.publicKeyFingerprint}>
              Key {formatShortFingerprint(device.publicKeyFingerprint)}
            </span>
          </div>
        </div>

        {!isRevoked && (
          <div className="flex items-center gap-1.5">
            {canManage ? (
              <>
                <Select
                  label={`Role for ${device.name}`}
                  value={device.role}
                  options={ROLE_OPTIONS}
                  disabled={busy}
                  onChange={changeRole}
                />
                <Button
                  disabled={busy || renaming}
                  onClick={() => {
                    setDraftName(device.name);
                    setRenaming(true);
                    setConfirmingRevoke(false);
                  }}
                >
                  <Pencil />
                  Rename
                </Button>
                {!confirmingRevoke && (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setConfirmingRevoke(true);
                      setRenaming(false);
                    }}
                  >
                    <ShieldOff />
                    Revoke
                  </Button>
                )}
              </>
            ) : (
              <Badge>{DEVICE_ROLE_LABELS[device.role]}</Badge>
            )}
          </div>
        )}
      </div>

      {renaming && (
        <form onSubmit={saveRename} className="flex flex-wrap items-end gap-2 pl-6">
          <div className="min-w-44 flex-1">
            <TextField
              label={`New name for ${device.name}`}
              value={draftName}
              onChange={setDraftName}
              required
              disabled={busy}
              autoFocus
            />
          </div>
          <Button onClick={() => setRenaming(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !draftName.trim()}>
            {busy && <Spinner />}
            Save
          </Button>
        </form>
      )}

      {confirmingRevoke && (
        <div className="bg-danger-fill border-danger-border rounded-field flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
          <span className="text-danger">
            Revoke <strong>{device.name}</strong>? Its key stops working at once.
          </span>
          <div className="flex items-center gap-1.5">
            <Button onClick={() => setConfirmingRevoke(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirmRevoke} disabled={busy}>
              {busy && <Spinner />}
              Confirm revoke
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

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
  devicesPromise: Promise<PairedDevicesResult>;
  localDevicePromise: Promise<LocalDeviceInfo | null>;
  onReload: () => void;
}) {
  const result = use(devicesPromise);
  const localDevice = use(localDevicePromise);
  const [actionError, setActionError] = useState<string | null>(null);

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

  return (
    <section aria-label="Paired devices" className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-md font-semibold">Paired devices</h3>
        <span className="text-label-secondary text-xs">
          {result.devices.filter((device) => device.revokedAtMs === null).length} active
        </span>
      </div>

      {actionError && (
        <div
          role="alert"
          className="bg-danger-fill border-danger-border text-danger rounded-field border px-3 py-2 text-sm"
        >
          {actionError}
        </div>
      )}

      {result.devices.length === 0 ? (
        <div className="border-separator text-label-secondary rounded-card border px-4 py-5 text-center text-sm">
          No paired devices reported.
        </div>
      ) : (
        <ul className="border-separator divide-separator rounded-card divide-y border">
          {result.devices.map((device) => (
            <DeviceRow
              key={device.deviceId}
              hostId={hostId}
              device={device}
              isCurrentDevice={localDevice?.deviceId === device.deviceId}
              canManage={canManage}
              onMutated={onReload}
              onError={setActionError}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
