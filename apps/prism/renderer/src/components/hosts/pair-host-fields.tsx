import {
  DEFAULT_HOST_PORT,
  formatAddressWithPort,
  type PairingTarget,
} from '#data/hosts/host-formatting';
import { Badge, Button, TextField } from '@prism/design-system';
import type { DiscoveredHost } from '@prism/shared';
import { Server, Wifi } from 'lucide-react';

/** Clickable list of unpaired Prism Hosts discovered on the local network via mDNS. */
export function DiscoveredHostList({
  hosts,
  selectedHostId,
  onSelect,
}: {
  hosts: DiscoveredHost[];
  selectedHostId: string | null;
  onSelect: (host: DiscoveredHost) => void;
}) {
  if (hosts.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label-secondary text-sm">Found on this network</span>
      <ul className="border-separator divide-separator rounded-field flex flex-col divide-y border">
        {hosts.map((host) => {
          const selected = selectedHostId === host.hostId;
          return (
            <li key={host.hostId}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(host)}
                className="hover:bg-fill aria-pressed:bg-fill-focused flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors"
              >
                <Wifi size={14} className="text-label-secondary shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{host.displayName}</span>
                  <span className="text-label-secondary block truncate text-xs">
                    {formatAddressWithPort(host.address, host.port)}
                  </span>
                </span>
                {selected && <Badge>Selected</Badge>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Selected discovered host summary or manual address and port fields for PAKE pairing. */
export function HostAddressFields({
  chosenHost,
  address,
  port,
  addressError,
  pairing,
  autoFocusAddress,
  onAddressChange,
  onPortChange,
  onEditAddress,
}: {
  chosenHost: PairingTarget | null;
  address: string;
  port: string;
  addressError: string | null;
  pairing: boolean;
  autoFocusAddress: boolean;
  onAddressChange: (value: string) => void;
  onPortChange: (value: string) => void;
  onEditAddress: () => void;
}) {
  if (chosenHost) {
    return (
      <div className="bg-fill border-separator rounded-field flex items-center gap-2.5 border px-3 py-2">
        <Server size={14} className="text-label-secondary shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{chosenHost.displayName}</div>
          <div className="text-label-secondary truncate text-xs">
            {formatAddressWithPort(chosenHost.address, chosenHost.port)}
          </div>
        </div>
        <Button disabled={pairing} onClick={onEditAddress}>
          Edit address
        </Button>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2.5">
      <TextField
        label="Host address"
        name="address"
        value={address}
        onChange={onAddressChange}
        placeholder="192.168.1.20 or photos.example.com"
        required
        disabled={pairing}
        autoFocus={autoFocusAddress}
        error={addressError}
      />
      <TextField
        label="Port"
        name="port"
        value={port}
        onChange={onPortChange}
        placeholder={String(DEFAULT_HOST_PORT)}
        disabled={pairing}
      />
    </div>
  );
}
