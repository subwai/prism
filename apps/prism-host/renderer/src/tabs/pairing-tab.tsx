import { DeviceRow } from '#components/device-row';
import { ResetOwnershipDialog } from '#components/reset-ownership-dialog';
import { formatCountdown } from '#format';
import { useCurrentSecond } from '#host-state-store';
import { Badge, Button, type Choice, ChoiceToggle, EmptyState } from '@prism/design-system';
import type { HostAppAPI, HostAppState } from '@prism/host-ipc';
import { mainProcessErrorMessage } from '@prism/shared';
import type { DeviceRole } from '@prism/sync';
import { Check, Copy, KeyRound, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';

const PAIRING_ROLE_CHOICES: Choice<DeviceRole>[] = [
  { label: 'Owner', value: 'owner' },
  { label: 'Member', value: 'member' },
  { label: 'Viewer', value: 'viewer' },
];

interface PairingTabProps {
  api: HostAppAPI;
  state: HostAppState;
}

/** Tab 2: Active setup/pairing code card, open/close window controls, devices, and reset ownership. */
export function PairingTab({ api, state }: PairingTabProps) {
  const [selectedRole, setSelectedRole] = useState<DeviceRole>('member');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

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

  const openWindow = async (): Promise<void> => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      await api.openPairingWindow({ role: selectedRole });
    } catch (openError) {
      setPairingError(mainProcessErrorMessage(openError));
    } finally {
      setPairingBusy(false);
    }
  };

  const closeWindow = async (): Promise<void> => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      await api.closePairingWindow();
    } catch (closeError) {
      setPairingError(mainProcessErrorMessage(closeError));
    } finally {
      setPairingBusy(false);
    }
  };

  const copyCode = async (code: string): Promise<void> => {
    await api.copyText(code);
    setCopiedCode(code);
    setTimeout(() => {
      setCopiedCode((current) => (current === code ? null : current));
    }, 2000);
  };

  const confirmResetOwnership = async (): Promise<void> => {
    setResetBusy(true);
    setResetError(null);
    try {
      await api.resetOwnership();
      setResetOpen(false);
    } catch (error) {
      setResetError(mainProcessErrorMessage(error));
    } finally {
      setResetBusy(false);
    }
  };

  const activeDevices = status.devices.filter((device) => device.revokedAtMs === null);

  return (
    <div className="flex flex-col gap-3">
      <section className="border-separator bg-fill rounded-card flex flex-col gap-3 border p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-label-secondary" />
            <h2 className="eyebrow">Pairing Window</h2>
          </div>
          {pairingWindow && (
            <Badge className="border-accent/50 text-accent">
              {pairingWindow.role} · {formatCountdown(pairingWindow.expiresAtMs, nowMs)}
            </Badge>
          )}
        </div>

        {pairingWindow ? (
          <div className="bg-surface border-edge-subtle rounded-field flex flex-wrap items-center justify-between gap-3 border px-4 py-3">
            <div>
              <p className="text-label-tertiary text-xs">One-time pairing code</p>
              <p
                data-testid="pairing-code"
                className="text-label mt-0.5 font-mono text-2xl font-semibold tracking-widest select-text"
              >
                {pairingWindow.code}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="primary"
                className="px-3 py-1.5"
                onClick={() => {
                  copyCode(pairingWindow.code).catch(() => null);
                }}
              >
                {copiedCode === pairingWindow.code ? <Check /> : <Copy />}
                {copiedCode === pairingWindow.code ? 'Copied' : 'Copy Code'}
              </Button>
              <Button
                disabled={pairingBusy}
                onClick={() => {
                  closeWindow().catch(() => null);
                }}
              >
                <X />
                Close Window
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-label-secondary text-sm">Grant role:</span>
              <ChoiceToggle
                label="Role for new device"
                choices={PAIRING_ROLE_CHOICES}
                value={selectedRole}
                onChange={setSelectedRole}
              />
            </div>
            <Button
              variant="primary"
              disabled={pairingBusy}
              className="px-3 py-1.5"
              onClick={() => {
                openWindow().catch(() => null);
              }}
            >
              {pairingBusy ? 'Opening…' : 'Open Pairing Window'}
            </Button>
          </div>
        )}

        {pairingError && (
          <p
            role="alert"
            className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-sm"
          >
            {pairingError}
          </p>
        )}
      </section>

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

      <section className="border-danger-border/50 bg-danger-fill/40 rounded-card flex flex-wrap items-center justify-between gap-3 border p-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <ShieldAlert size={14} className="text-danger" />
            <h2 className="text-label text-sm font-semibold">Reset Ownership</h2>
          </div>
          <p className="text-label-secondary mt-0.5 text-xs">
            Lost access to every owner device? Revoke all owners and open a fresh setup code.
          </p>
        </div>
        <Button
          variant="danger"
          className="px-3 py-1.5 text-sm"
          onClick={() => {
            setResetError(null);
            setResetOpen(true);
          }}
        >
          Reset Ownership…
        </Button>
      </section>

      {resetOpen && (
        <ResetOwnershipDialog
          busy={resetBusy}
          error={resetError}
          onCancel={() => {
            setResetOpen(false);
          }}
          onConfirm={() => {
            confirmResetOwnership().catch(() => null);
          }}
        />
      )}
    </div>
  );
}
