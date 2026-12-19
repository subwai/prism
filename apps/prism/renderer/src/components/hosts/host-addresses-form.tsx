import { hostAddressRows, parseHostPort } from '#data/hosts/host-formatting';
import { Button, Property, PropertyList, Spinner, TextField } from '@prism/design-system';
import { errorMessage, type SavedHost } from '@prism/shared';
import { Globe, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';

/** Displays remembered host addresses and lets the user edit the custom hostname and port. */
export function HostAddressesForm({ host, onSaved }: { host: SavedHost; onSaved: () => void }) {
  const [customAddress, setCustomAddress] = useState(host.addresses.custom ?? '');
  const [port, setPort] = useState(String(host.port));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSavedNotice(false);
    const parsedPort = parseHostPort(port, host.port);
    if (parsedPort.kind === 'invalid') {
      setError(parsedPort.error);
      return;
    }
    const trimmedCustom = customAddress.trim();
    setSaving(true);
    try {
      await globalThis.app.hosts.updateAddresses({
        customAddress: trimmedCustom || null,
        hostId: host.hostId,
        port: parsedPort.port,
      });
      setSavedNotice(true);
      onSaved();
    } catch (error_) {
      setError(errorMessage(error_));
    } finally {
      setSaving(false);
    }
  }

  const addressRows = hostAddressRows(host.addresses);

  return (
    <section
      aria-label="Connection addresses"
      className="border-separator bg-fill/40 rounded-card flex flex-col gap-3 border p-4"
    >
      <div className="flex items-center gap-2">
        <Globe size={15} className="text-label-secondary shrink-0" aria-hidden />
        <h3 className="text-md font-semibold">Connection addresses</h3>
      </div>

      {addressRows.length > 0 && (
        <PropertyList>
          {addressRows.map((row) => (
            <Property key={row.label} name={row.label}>
              {row.value}
            </Property>
          ))}
        </PropertyList>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-3" noValidate>
        <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2.5">
          <TextField
            label="Custom hostname"
            name="customAddress"
            value={customAddress}
            onChange={(value) => {
              setCustomAddress(value);
              setSavedNotice(false);
              setError(null);
            }}
            placeholder="home.example.com"
            hint="Optional dynamic DNS name or static address for connecting away from home."
            disabled={saving}
          />
          <TextField
            label="Port"
            name="port"
            value={port}
            onChange={(value) => {
              setPort(value);
              setSavedNotice(false);
              setError(null);
            }}
            disabled={saving}
          />
        </div>
        {error && (
          <div
            role="alert"
            className="bg-danger-fill border-danger-border text-danger rounded-field border px-3 py-2 text-sm"
          >
            {error}
          </div>
        )}
        <div className="flex items-center justify-end gap-2">
          {savedNotice && (
            <span role="status" className="text-label-secondary text-xs">
              Address saved
            </span>
          )}
          <Button type="submit" disabled={saving}>
            {saving && <Spinner />}
            {saving ? 'Saving…' : 'Save address'}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** Inline-confirmed control for removing a saved Prism Host from this computer. */
export function ForgetHostSection({
  host,
  onRemoved,
}: {
  host: Pick<SavedHost, 'displayName' | 'hostId'>;
  onRemoved: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function forgetHost() {
    setForgetting(true);
    setError(null);
    try {
      await globalThis.app.hosts.removeSavedHost(host.hostId);
      onRemoved();
    } catch (error_) {
      setError(errorMessage(error_));
      setForgetting(false);
    }
  }

  return (
    <section
      aria-label="Remove host from this computer"
      className="border-separator rounded-card flex flex-col gap-2.5 border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-md font-semibold">Forget this host</h3>
          <p className="text-label-secondary text-sm">
            Removes the saved connection on this computer. Photos on the host are untouched.
          </p>
        </div>
        {!confirming && (
          <Button onClick={() => setConfirming(true)}>
            <Trash2 />
            Forget host
          </Button>
        )}
      </div>
      {confirming && (
        <div className="bg-danger-fill border-danger-border rounded-field flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
          <span className="text-danger">
            Remove <strong>{host.displayName}</strong> from this computer?
          </span>
          <div className="flex items-center gap-1.5">
            <Button onClick={() => setConfirming(false)} disabled={forgetting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={forgetHost} disabled={forgetting}>
              {forgetting && <Spinner />}
              Confirm forget
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className="text-danger text-sm">
          {error}
        </div>
      )}
    </section>
  );
}
