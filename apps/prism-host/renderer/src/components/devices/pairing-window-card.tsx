import { ErrorText } from '#components/error-text';
import { formatCountdown } from '#format';
import { useHostChange } from '#use-host-change';
import { Badge, Button, ChoiceToggle } from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { DEVICE_ROLE_OPTIONS, type DeviceRole } from '@prism/shared';
import { Check, Copy, KeyRound, X } from 'lucide-react';
import { useState } from 'react';

/** How long the copy button says the code was copied. */
const COPIED_NOTICE_MS = 2000;

/** Opens and closes the host's pairing window, and shows its one-time code while it is open. */
export function PairingWindowCard({
  api,
  nowMs,
  pairingWindow,
}: {
  api: HostAppAPI;
  nowMs: number;
  pairingWindow: HostControlStatus['pairingWindow'];
}) {
  const [selectedRole, setSelectedRole] = useState<DeviceRole>('member');
  const { busy, error, run } = useHostChange();

  return (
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
            <CopyCodeButton api={api} code={pairingWindow.code} />
            <Button disabled={busy} onClick={() => run(() => api.closePairingWindow())}>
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
              choices={DEVICE_ROLE_OPTIONS}
              value={selectedRole}
              onChange={setSelectedRole}
            />
          </div>
          <Button
            variant="primary"
            disabled={busy}
            className="px-3 py-1.5"
            onClick={() => run(() => api.openPairingWindow({ role: selectedRole }))}
          >
            {busy ? 'Opening…' : 'Open Pairing Window'}
          </Button>
        </div>
      )}

      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}

/** Copies the pairing code, and says so for a moment. */
function CopyCodeButton({ api, code }: { api: HostAppAPI; code: string }) {
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const copyCode = async (): Promise<void> => {
    await api.copyText(code);
    setCopiedCode(code);
    setTimeout(() => {
      setCopiedCode((current) => (current === code ? null : current));
    }, COPIED_NOTICE_MS);
  };

  const isCopied = copiedCode === code;
  return (
    <Button
      variant="primary"
      className="px-3 py-1.5"
      onClick={() => {
        copyCode().catch(() => null);
      }}
    >
      {isCopied ? <Check /> : <Copy />}
      {isCopied ? 'Copied' : 'Copy Code'}
    </Button>
  );
}
