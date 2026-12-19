import { check, pipe, string, transform } from 'valibot';

/** Standard UDP port used for Wake-on-LAN Magic Packets. */
export const WAKE_ON_LAN_PORT = 9;

/** Fixed byte length of a Wake-on-LAN Magic Packet: 6 sync bytes + 16 × 6 MAC bytes. */
export const MAGIC_PACKET_LENGTH = 102;

const MAC_SYNC_BYTES = 6;
const MAC_REPEAT_COUNT = 16;
const MAC_OCTET_COUNT = 6;
const ZERO_MAC_ADDRESS = '00:00:00:00:00:00';
const BROADCAST_MAC_ADDRESS = 'ff:ff:ff:ff:ff:ff';

const COLON_MAC_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/iu;
const HYPHEN_MAC_PATTERN = /^[0-9a-f]{2}(?:-[0-9a-f]{2}){5}$/iu;

/**
 * Validates a 6-byte hardware MAC address (`aa:bb:cc:dd:ee:ff` or `AA-BB-CC-DD-EE-FF`) and
 * normalizes it to lowercase colon-separated form. Rejects all-zeros (`00:00:00:00:00:00`),
 * broadcast (`ff:ff:ff:ff:ff:ff`), and malformed addresses.
 */
export function normalizeMacAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (!COLON_MAC_PATTERN.test(trimmed) && !HYPHEN_MAC_PATTERN.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.toLowerCase().replaceAll('-', ':');
  if (normalized === ZERO_MAC_ADDRESS || normalized === BROADCAST_MAC_ADDRESS) {
    return null;
  }
  return normalized;
}

/** Valibot schema that validates a 6-byte LAN MAC address and normalizes it to `xx:xx:xx:xx:xx:xx`. */
export const MacAddressSchema = pipe(
  string('Expected a MAC address.'),
  check(
    (value) => normalizeMacAddress(value) !== null,
    'Expected a valid 6-byte MAC address (for example aa:bb:cc:dd:ee:ff).',
  ),
  transform((value) => normalizeMacAddress(value) ?? value),
);

/**
 * Builds the 102-byte Wake-on-LAN Magic Packet for `macAddress`: six `0xff` sync bytes followed
 * by sixteen repetitions of the 6-byte hardware address.
 */
export function buildWakeOnLanPacket(macAddress: string): Uint8Array {
  const normalized = normalizeMacAddress(macAddress);
  if (normalized === null) {
    throw new Error(`Invalid MAC address for Wake-on-LAN packet: "${macAddress}".`);
  }

  const macBytes = normalized.split(':').map((octet) => Number.parseInt(octet, 16));
  const packet = new Uint8Array(MAGIC_PACKET_LENGTH);
  packet.fill(0xff, 0, MAC_SYNC_BYTES);

  for (let repeat = 0; repeat < MAC_REPEAT_COUNT; repeat += 1) {
    const offset = MAC_SYNC_BYTES + repeat * MAC_OCTET_COUNT;
    for (let index = 0; index < MAC_OCTET_COUNT; index += 1) {
      packet[offset + index] = macBytes[index] ?? 0;
    }
  }

  return packet;
}
