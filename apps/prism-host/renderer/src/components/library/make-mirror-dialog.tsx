import { ErrorText } from '#components/error-text';
import { useHostChange } from '#use-host-change';
import {
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  FolderPickerDialog,
  TextField,
} from '@prism/design-system';
import type { HostAppAPI, HostControlStatus } from '@prism/host-ipc';
import { describeTakingOverCopy, mainProcessErrorMessage, parseHostOrigin } from '@prism/shared';
import { type FormEvent, useId, useState } from 'react';

/**
 * Makes this host a mirror in two steps: where its copy of the library goes, or is already, and
 * then which primary to copy, by its address and a code from its pairing window.
 */
export function MakeMirrorDialog({
  api,
  onClose,
  status,
}: {
  api: HostAppAPI;
  onClose: () => void;
  status: HostControlStatus;
}) {
  const [location, setLocation] = useState<string | null>(null);
  const [isExistingCopy, setIsExistingCopy] = useState(false);

  if (location !== null) {
    return (
      <ChoosePrimaryDialog
        api={api}
        isExistingCopy={isExistingCopy}
        location={location}
        onClose={onClose}
      />
    );
  }
  return (
    <FolderPickerDialog
      title="Choose Where to Keep the Copy"
      description={`Prism Host makes a new “Photos” folder in the place you pick, and leaves everything else there alone.${
        status.libraryId
          ? ' This host stops sharing the library it has now, whose files stay as they are.'
          : ''
      }`}
      checkbox={{
        checked: isExistingCopy,
        label: 'The folder I pick is already a copy of the library',
        onChange: setIsExistingCopy,
      }}
      confirmLabel="Continue"
      source={{ browseFolders: api.browseFolders, describeError: mainProcessErrorMessage }}
      initialFolderPath={null}
      isMac={api.platform === 'darwin'}
      onChoose={(folderPath) => {
        setLocation(folderPath);
        return Promise.resolve();
      }}
      onClose={onClose}
    />
  );
}

/**
 * Asks for the primary's address and pairing code, and makes the mirror. For a folder that is
 * already a copy, it first says what the mirror does to it.
 */
function ChoosePrimaryDialog({
  api,
  isExistingCopy,
  location,
  onClose,
}: {
  api: HostAppAPI;
  isExistingCopy: boolean;
  location: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const { busy, error, run } = useHostChange();
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);

  const makeMirror = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const primary = parseHostOrigin(address);
    if (primary.kind === 'invalid') {
      setAddressError(primary.error);
      return;
    }
    const wanted = {
      code: code.trim(),
      isExistingCopy,
      location,
      primaryOrigin: primary.origin,
    };
    if (await run(() => api.makeMirror(wanted))) {
      onClose();
    }
  };

  return (
    <Dialog labelledBy={titleId} describedBy={descriptionId} onClose={onClose} size="small">
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          makeMirror(event).catch(() => null);
        }}
      >
        <DialogTitle id={titleId}>Connect to the Primary</DialogTitle>
        <p id={descriptionId} className="text-label-secondary text-sm leading-relaxed">
          On the library’s primary host, open Prism Host, go to Devices and open a pairing window
          for a viewer. Then enter its code here, with the primary’s address.
        </p>
        {isExistingCopy && (
          <p className="text-label text-sm leading-relaxed">{describeTakingOverCopy(location)}</p>
        )}
        <TextField
          label="Primary’s address"
          value={address}
          onChange={(value) => {
            setAddress(value);
            setAddressError(null);
          }}
          placeholder="192.168.1.20:8443"
          required
          autoFocus
          disabled={busy}
          error={addressError}
        />
        <TextField
          label="Pairing code"
          value={code}
          onChange={setCode}
          placeholder="ABCD-EFGH"
          required
          disabled={busy}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <DialogFooter>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Making Mirror…' : 'Make Mirror'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
