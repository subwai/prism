import { askDeviceInfo } from '#device-info';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
/** How long devices get to answer; each waits a random part of the `MX` seconds asked for. */
const LISTEN_MS = 3000;

/** What to ask for: a Samsung TV's remote control, which some models leave out, and its casting. */
const SEARCH_TARGETS = [
  'urn:samsung.com:device:RemoteControlReceiver:1',
  'urn:dial-multiscreen-org:service:dial:1',
];

/** A Frame found on the network. */
export interface FoundFrameTV {
  address: string;
  modelName: string;
  name: string;
}

function searchMessage(target: string): string {
  return [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    `ST: ${target}`,
    '',
    '',
  ].join('\r\n');
}

/** This computer's own IPv4 address on each network it is on. */
function ownAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
}

/**
 * The addresses of the devices that answer on the network `ownAddress` is on. Sending from that
 * address picks the network: left to itself, the system may pick a virtual one, such as a VPN's.
 */
function searchFrom(ownAddress: string): Promise<string[]> {
  return new Promise((resolve) => {
    const answered = new Set<string>();
    const socket = createSocket('udp4');
    const timer = setTimeout(() => socket.close(), LISTEN_MS);
    socket.on('message', (_message, from) => answered.add(from.address));
    // A network that can't be asked, such as one that just went away, has no TVs to offer.
    socket.once('error', () => socket.close());
    socket.once('close', () => {
      clearTimeout(timer);
      resolve([...answered]);
    });
    socket.bind({ address: ownAddress }, () => {
      for (const target of SEARCH_TARGETS) {
        socket.send(searchMessage(target), SSDP_PORT, SSDP_ADDRESS, () => null);
      }
    });
  });
}

/** Finds the Frames on this computer's networks, which takes a few seconds. */
export async function findFrameTVs(): Promise<FoundFrameTV[]> {
  const answers = await Promise.all(ownAddresses().map((address) => searchFrom(address)));
  const found = await Promise.all(
    [...new Set(answers.flat())].map(async (address) => {
      const info = await askDeviceInfo(address);
      return info?.isFrame ? { address, modelName: info.modelName, name: info.name } : null;
    }),
  );
  return found.filter((tv) => tv !== null);
}
