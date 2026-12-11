import {
  DEVICE_ROLE_DESCRIPTIONS,
  DEVICE_ROLE_LABELS,
  formatHostActionError,
  formatPairingCountdown,
} from '#data/hosts/host-formatting';
import { useSecondClock } from '#data/hosts/host-stores';
import { Badge, Button, Select, Spinner } from '@prism/design-system';
import { DEVICE_ROLES, type DeviceRole, errorMessage, type PairingWindowInfo } from '@prism/shared';
import { Check, Copy, KeyRound, X } from 'lucide-react';
import { useState } from 'react';

const ROLE_OPTIONS = DEVICE_ROLES.map((role) => ({
  label: DEVICE_ROLE_LABELS[role],
  value: role,
}));

/**
 * Owner control for opening and closing a single-use PAKE pairing window on a Prism Host,
 * displaying the generated code and its live expiry countdown.
 */
export function PairingWindowCard({
  hostId,
  initiallyOpen,
  onChanged,
}: {
  hostId: string;
  /** Whether the host's live status reports a pairing window is already open (e.g. from another owner). */
  initiallyOpen: boolean;
  onChanged: () => void;
}) {
  const [role, setRole] = useState<DeviceRole>('member');
  const [activeWindow, setActiveWindow] = useState<PairingWindowInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const nowMs = useSecondClock(activeWindow !== null);
  const countdown = activeWindow ? formatPairingCountdown(activeWindow.expiresAtMs, nowMs) : null;
  const expired = activeWindow !== null && nowMs >= activeWindow.expiresAtMs;

  async function openWindow() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const info = await globalThis.app.hosts.openPairingWindow({ hostId, role });
      setActiveWindow(info);
      onChanged();
    } catch (error_) {
      setError(formatHostActionError(errorMessage(error_)));
    } finally {
      setBusy(false);
    }
  }

  async function closeWindow() {
    setBusy(true);
    setError(null);
    try {
      await globalThis.app.hosts.closePairingWindow(hostId);
      setActiveWindow(null);
      onChanged();
    } catch (error_) {
      setError(formatHostActionError(errorMessage(error_)));
    } finally {
      setBusy(false);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      // Clipboard may be unavailable in restricted contexts; the code stays selectable.
    }
  }

  return (
    <section
      aria-label="Pair another device"
      className="border-separator bg-fill/40 rounded-card flex flex-col gap-3 border p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-md font-semibold">Pair another device</h3>
          <p className="text-label-secondary text-sm">
            Create a single-use code to pair another computer with this host.
          </p>
        </div>
        {(activeWindow && !expired) || initiallyOpen ? <Badge>Window open</Badge> : null}
      </div>

      {activeWindow && !expired ? (
        <div className="border-separator bg-surface rounded-field flex flex-col gap-3 border p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound size={15} className="text-accent shrink-0" aria-hidden />
              <code
                data-testid="pairing-window-code"
                className="text-xl font-semibold tracking-widest select-text"
              >
                {activeWindow.code}
              </code>
            </div>
            <div className="flex items-center gap-1.5">
              <Button onClick={() => copyCode(activeWindow.code)}>
                {copied ? <Check /> : <Copy />}
                {copied ? 'Copied' : 'Copy code'}
              </Button>
              <Button onClick={closeWindow} disabled={busy}>
                <X />
                Close window
              </Button>
            </div>
          </div>
          <div className="text-label-secondary flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span>Grants role: {DEVICE_ROLE_LABELS[activeWindow.role]}</span>
            <span>·</span>
            <span>{countdown}</span>
            <span>·</span>
            <span>Locks after {activeWindow.maxAttempts} failed attempts</span>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {initiallyOpen && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-label-secondary">
                A pairing window is currently open on this host.
              </span>
              <Button onClick={closeWindow} disabled={busy}>
                <X />
                Close active window
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <Select
              label="Role for new device"
              showLabel
              value={role}
              options={ROLE_OPTIONS}
              disabled={busy}
              onChange={setRole}
            />
            <Button variant="primary" onClick={openWindow} disabled={busy}>
              {busy ? <Spinner /> : <KeyRound />}
              {busy ? 'Opening…' : 'Create pairing code'}
            </Button>
          </div>
          <p className="text-label-tertiary text-xs">{DEVICE_ROLE_DESCRIPTIONS[role]}</p>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-danger-fill border-danger-border text-danger rounded-field border px-3 py-2 text-sm"
        >
          {error}
        </div>
      )}
    </section>
  );
}
