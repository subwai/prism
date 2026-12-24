import { useMinuteClock } from '#data/activity/activity-store';
import { DEVICE_ROLE_LABELS, DEVICE_ROLE_OPTIONS } from '#data/hosts/host-formatting';
import { timeAgo } from '#data/time-ago';
import { Badge, Button, Select, Spinner, TextField } from '@prism/design-system';
import { type DeviceRole, formatShortFingerprint, type PairedDeviceInfo } from '@prism/shared';
import { Laptop, Pencil, ShieldOff } from 'lucide-react';
import { type FormEvent, useState } from 'react';

/** What a device's row has open below it. */
type OpenForm = 'none' | 'rename' | 'revoke';

/** One device paired with a host, which an owner can rename, give another role or revoke. */
export function DeviceRow({
  hostId,
  device,
  isCurrentDevice,
  canManage,
  busy,
  onChange,
}: {
  hostId: string;
  device: PairedDeviceInfo;
  isCurrentDevice: boolean;
  canManage: boolean;
  busy: boolean;
  /** Runs a change to the device, and shows why if it fails. Answers whether it worked. */
  onChange: (change: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [openForm, setOpenForm] = useState<OpenForm>('none');
  const target = { deviceId: device.deviceId, hostId };
  const { hosts } = globalThis.app;

  async function rename(name: string) {
    if (await onChange(() => hosts.renameDevice({ ...target, name }))) {
      setOpenForm('none');
    }
  }

  async function changeRole(role: DeviceRole) {
    if (role !== device.role) {
      await onChange(() => hosts.updateDeviceRole({ ...target, role }));
    }
  }

  async function revoke() {
    await onChange(() => hosts.revokeDevice(target));
    setOpenForm('none');
  }

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Laptop size={15} className="text-label-secondary shrink-0" aria-hidden />
        <DeviceSummary device={device} isCurrentDevice={isCurrentDevice} />
        <div className="flex items-center gap-1.5">
          {canManage ? (
            <>
              <Select
                label={`Role for ${device.name}`}
                value={device.role}
                options={DEVICE_ROLE_OPTIONS}
                disabled={busy}
                onChange={changeRole}
              />
              <Button
                disabled={busy || openForm === 'rename'}
                onClick={() => setOpenForm('rename')}
              >
                <Pencil />
                Rename
              </Button>
              {openForm !== 'revoke' && (
                <Button disabled={busy} onClick={() => setOpenForm('revoke')}>
                  <ShieldOff />
                  Revoke
                </Button>
              )}
            </>
          ) : (
            <Badge>{DEVICE_ROLE_LABELS[device.role]}</Badge>
          )}
        </div>
      </div>

      {openForm === 'rename' && (
        <RenameDeviceForm
          busy={busy}
          currentName={device.name}
          onCancel={() => setOpenForm('none')}
          onRename={rename}
        />
      )}
      {openForm === 'revoke' && (
        <RevokeDeviceConfirmation
          busy={busy}
          deviceName={device.name}
          onCancel={() => setOpenForm('none')}
          onRevoke={revoke}
        />
      )}
    </li>
  );
}

/** The device's name, when it last connected and its key. */
function DeviceSummary({
  device,
  isCurrentDevice,
}: {
  device: PairedDeviceInfo;
  isCurrentDevice: boolean;
}) {
  const now = useMinuteClock();
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="truncate font-medium">{device.name}</span>
        {isCurrentDevice && <Badge>This device</Badge>}
      </div>
      <div className="text-label-secondary flex flex-wrap items-center gap-x-2 text-xs">
        <span>
          {device.lastSeenMs ? `Last seen ${timeAgo(device.lastSeenMs, now)}` : 'Never connected'}
        </span>
        <span>·</span>
        <span title={device.publicKeyFingerprint}>
          Key {formatShortFingerprint(device.publicKeyFingerprint)}
        </span>
      </div>
    </div>
  );
}

function RenameDeviceForm({
  busy,
  currentName,
  onCancel,
  onRename,
}: {
  busy: boolean;
  currentName: string;
  onCancel: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const [draftName, setDraftName] = useState(currentName);
  const newName = draftName.trim();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newName) {
      await onRename(newName);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 pl-6">
      <div className="min-w-44 flex-1">
        <TextField
          label={`New name for ${currentName}`}
          value={draftName}
          onChange={setDraftName}
          required
          disabled={busy}
          autoFocus
        />
      </div>
      <Button onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" disabled={busy || !newName}>
        {busy && <Spinner />}
        Save
      </Button>
    </form>
  );
}

function RevokeDeviceConfirmation({
  busy,
  deviceName,
  onCancel,
  onRevoke,
}: {
  busy: boolean;
  deviceName: string;
  onCancel: () => void;
  onRevoke: () => Promise<void>;
}) {
  return (
    <div className="bg-danger-fill border-danger-border rounded-field flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
      <span className="text-danger">
        Revoke <strong>{deviceName}</strong>? Its key stops working at once.
      </span>
      <div className="flex items-center gap-1.5">
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" onClick={onRevoke} disabled={busy}>
          {busy && <Spinner />}
          Confirm revoke
        </Button>
      </div>
    </div>
  );
}
