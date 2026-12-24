import { ErrorNotice } from '#components/hosts/error-notice';
import { DiscoveredHostList, HostAddressFields } from '#components/hosts/pairing/pair-host-fields';
import { classifyPairingError, type PairingTarget } from '#data/hosts/host-formatting';
import { loadLocalDevice } from '#data/hosts/host-requests';
import { useDiscoveredHosts } from '#data/hosts/host-stores';
import {
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  Spinner,
  TextField,
} from '@prism/design-system';
import {
  DEFAULT_HOST_PORT,
  type DiscoveredHost,
  mainProcessErrorMessage,
  parseHostAddressInput,
  type SavedHost,
} from '@prism/shared';
import { type FormEvent, Suspense, use, useId, useMemo, useState } from 'react';

function PairHostForm({
  initialHost,
  localDevicePromise,
  titleId,
  onPaired,
  onClose,
}: {
  initialHost: PairingTarget | null;
  localDevicePromise: ReturnType<typeof loadLocalDevice>;
  titleId: string;
  onPaired: (host: SavedHost) => void;
  onClose: () => void;
}) {
  const localDevice = use(localDevicePromise);
  const unpaired = useDiscoveredHosts(true).filter((host) => !host.paired);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(initialHost?.hostId ?? null);
  const [address, setAddress] = useState(initialHost?.address ?? '');
  const [port, setPort] = useState(String(initialHost?.port ?? DEFAULT_HOST_PORT));
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState(localDevice?.deviceName ?? '');
  const [customAddress, setCustomAddress] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);

  function chooseDiscovered(host: DiscoveredHost) {
    setSelectedHostId(host.hostId);
    setAddress(host.address);
    setPort(String(host.port));
    setAddressError(null);
    setSubmitError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddressError(null);
    setCodeError(null);
    setSubmitError(null);
    const parsedAddress = parseHostAddressInput(address, port);
    if (parsedAddress.kind === 'invalid') {
      setAddressError(parsedAddress.error);
      return;
    }
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setCodeError('Enter the one-time setup or pairing code.');
      return;
    }
    setPairing(true);
    try {
      const result = await globalThis.app.hosts.pair({
        address: parsedAddress.address,
        code: trimmedCode,
        customAddress: customAddress.trim() || undefined,
        deviceName: deviceName.trim() || undefined,
        port: parsedAddress.port,
      });
      if (result.kind === 'failed') {
        setSubmitError(classifyPairingError(result.error));
        return;
      }
      onPaired(result.host);
    } catch (error) {
      setSubmitError(classifyPairingError(mainProcessErrorMessage(error)));
    } finally {
      setPairing(false);
    }
  }

  const chosenHost =
    (selectedHostId && unpaired.find((host) => host.hostId === selectedHostId)) ||
    (initialHost && selectedHostId === initialHost.hostId ? initialHost : null);

  return (
    <form
      className="flex max-h-[85vh] flex-col gap-3 overflow-y-auto"
      onSubmit={handleSubmit}
      noValidate
    >
      <div className="flex flex-col gap-1">
        <DialogTitle id={titleId}>
          {chosenHost ? `Pair with ${chosenHost.displayName}` : 'Pair with a Prism Host'}
        </DialogTitle>
        <p className="text-label-secondary text-sm">
          Enter the one-time setup code shown on Prism Host or created by an owner device.
        </p>
      </div>
      {!initialHost && (
        <DiscoveredHostList
          hosts={unpaired}
          selectedHostId={selectedHostId}
          onSelect={chooseDiscovered}
        />
      )}
      <HostAddressFields
        chosenHost={chosenHost}
        address={address}
        port={port}
        addressError={addressError}
        pairing={pairing}
        autoFocusAddress={!initialHost}
        onAddressChange={(value) => {
          setAddress(value);
          setAddressError(null);
        }}
        onPortChange={(value) => {
          setPort(value);
          setAddressError(null);
        }}
        onEditAddress={() => setSelectedHostId(null)}
      />
      <TextField
        label="One-time pairing code"
        name="code"
        value={code}
        onChange={(value) => {
          setCode(value);
          setCodeError(null);
          setSubmitError(null);
        }}
        placeholder="ABCD-1234"
        required
        disabled={pairing}
        autoFocus={Boolean(chosenHost)}
        error={codeError}
      />
      <TextField
        label="Device name (optional)"
        name="deviceName"
        value={deviceName}
        onChange={setDeviceName}
        placeholder={localDevice?.deviceName ?? 'This computer'}
        hint="How this computer appears in the host’s paired devices list."
        disabled={pairing}
      />
      <TextField
        label="Custom remote hostname (optional)"
        name="customAddress"
        value={customAddress}
        onChange={setCustomAddress}
        placeholder="home.example.com"
        hint="Optional dynamic DNS name for reaching this host away from home."
        disabled={pairing}
      />
      {submitError && <ErrorNotice>{submitError}</ErrorNotice>}
      <DialogFooter>
        <Button onClick={onClose} disabled={pairing}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={pairing}>
          {pairing && <Spinner />}
          {pairing ? 'Pairing…' : 'Pair host'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Native modal `<dialog>` for pairing this computer with a Prism Host using a one-time PAKE code.
 * Can start pre-filled with `initialHost`, one heard on the network or a saved host to pair
 * again, or open in manual address mode.
 */
export function PairHostDialog({
  initialHost = null,
  localDevicePromise: givenLocalDevice,
  onPaired,
  onClose,
}: {
  initialHost?: PairingTarget | null;
  /** Preloaded local device identity so the dialog opens without a loading flash. */
  localDevicePromise?: ReturnType<typeof loadLocalDevice>;
  onPaired: (host: SavedHost) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const ownLocalDevice = useMemo(
    () => (givenLocalDevice ? null : loadLocalDevice()),
    [givenLocalDevice],
  );
  const localDevicePromise = givenLocalDevice ?? ownLocalDevice ?? loadLocalDevice();
  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="small">
      <Suspense
        fallback={<div className="text-label-secondary py-6 text-center text-sm">Loading…</div>}
      >
        <PairHostForm
          initialHost={initialHost}
          localDevicePromise={localDevicePromise}
          titleId={titleId}
          onPaired={onPaired}
          onClose={onClose}
        />
      </Suspense>
    </Dialog>
  );
}
