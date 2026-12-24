import { ErrorText } from '#components/error-text';
import { useHostChange } from '#use-host-change';
import { Button, TextField } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { parseHostOrigin } from '@prism/shared';
import { type FormEvent, useState } from 'react';

/** Tells a mirror that can't reach its primary where the primary is now. */
export function PrimaryAddressForm({
  api,
  onChanged,
}: {
  api: HostAppAPI;
  /** Runs once the mirror has found its primary at the new address. */
  onChanged: () => Promise<unknown>;
}) {
  const { busy, error, run } = useHostChange();
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);

  const changeAddress = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const primary = parseHostOrigin(address);
    if (primary.kind === 'invalid') {
      setAddressError(primary.error);
      return;
    }
    await run(async () => {
      await api.changePrimaryAddress(primary.origin);
      await onChanged();
    });
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        changeAddress(event).catch(() => null);
      }}
    >
      <p className="text-label-secondary text-sm">
        If the primary’s address has changed, enter the new one.
      </p>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            label="Primary’s address"
            value={address}
            onChange={(value) => {
              setAddress(value);
              setAddressError(null);
            }}
            placeholder="192.168.1.20:8443"
            required
            disabled={busy}
            error={addressError}
          />
        </div>
        <Button type="submit" disabled={busy}>
          Update Address
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}
