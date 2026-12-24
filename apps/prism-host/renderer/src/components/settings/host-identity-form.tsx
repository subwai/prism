import { Button, TextField } from '@prism/design-system';
import type { HostControlStatus, PersistedHostSettings } from '@prism/host-ipc';
import { MAX_PORT } from '@prism/shared';
import { Save } from 'lucide-react';
import { useState } from 'react';

/** The name and port typed, or an error to show if either can't be used. */
function readHostIdentity(name: string, port: string): { name: string; port: number } {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error('Host name cannot be empty.');
  }
  const parsedPort = Number(port.trim());
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > MAX_PORT) {
    throw new Error('Port must be a whole number between 0 and 65535.');
  }
  return { name: trimmedName, port: parsedPort };
}

/** The host's name and port, saved together. */
export function HostIdentityForm({
  busy,
  onSave,
  settings,
}: {
  busy: boolean;
  /** Saves the settings `read` returns, and shows why if it throws. Answers whether it worked. */
  onSave: (read: () => PersistedHostSettings) => Promise<boolean>;
  settings: HostControlStatus['settings'];
}) {
  // What is typed and not saved yet, or `null` to show what the host has.
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftPort, setDraftPort] = useState<string | null>(null);
  const name = draftName ?? settings.name;
  const port = draftPort ?? String(settings.port);
  const isChanged = name.trim() !== settings.name || port.trim() !== String(settings.port);

  const save = async (): Promise<void> => {
    if (await onSave(() => readHostIdentity(name, port))) {
      setDraftName(null);
      setDraftPort(null);
    }
  };

  return (
    <form
      className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] items-start gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        save().catch(() => null);
      }}
    >
      <TextField label="Host Name" value={name} onChange={setDraftName} disabled={busy} />
      <TextField
        label="Port"
        value={port}
        onChange={setDraftPort}
        disabled={busy}
        hint="Changing port requires a restart"
      />
      <Button
        type="submit"
        variant="primary"
        disabled={busy || !isChanged}
        // Down past the fields' labels, so it lines up with the fields themselves.
        className="mt-5.5 px-3 py-1.5"
      >
        <Save />
        Save
      </Button>
    </form>
  );
}
