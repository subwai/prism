import { formatIpv4Octets } from '#discovery/remote/ip-addresses';
/* oxlint-disable no-bitwise -- Linux /proc/net/route flags and hex gateway fields use bit masks. */
import { parseIpv4Octets } from '@prism/shared';
import { execFile as execFileCallback } from 'node:child_process';
import { readFile as readFilePromise } from 'node:fs/promises';
import { endianness as osEndianness } from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCallback);

const GATEWAY_COMMAND_TIMEOUT_MS = 2000;
const LINUX_RTF_GATEWAY_FLAG = 0x2;

/**
 * Parses `/proc/net/route` on Linux and returns the first default IPv4 gateway address, or `null`
 * if no default route is present.
 */
export function parseLinuxProcNetRoute(
  content: string,
  endianness: 'BE' | 'LE' = osEndianness(),
): string | null {
  const lines = content.split(/\r?\n/u);
  for (let index = 1; index < lines.length; index += 1) {
    const columns = lines[index]?.trim().split(/\s+/u);
    if (!columns || columns.length < 4) {
      continue;
    }
    const [, destination, gatewayHex, flagsHex] = columns;
    if (!destination || !gatewayHex || !flagsHex || destination !== '00000000') {
      continue;
    }
    const flags = Number.parseInt(flagsHex, 16);
    if (Number.isNaN(flags) || (flags & LINUX_RTF_GATEWAY_FLAG) === 0) {
      continue;
    }
    if (!/^[0-9a-fA-F]{8}$/u.test(gatewayHex) || gatewayHex === '00000000') {
      continue;
    }
    const raw = Number.parseInt(gatewayHex, 16);
    const octets: [number, number, number, number] =
      endianness === 'LE'
        ? [raw & 0xff, (raw >>> 8) & 0xff, (raw >>> 16) & 0xff, (raw >>> 24) & 0xff]
        : [(raw >>> 24) & 0xff, (raw >>> 16) & 0xff, (raw >>> 8) & 0xff, raw & 0xff];
    return formatIpv4Octets(octets);
  }
  return null;
}

/** Parses `route -n get default` output on macOS and returns the IPv4 gateway, or `null`. */
export function parseMacRouteOutput(output: string): string | null {
  const match = /^\s*gateway:\s*(?<gateway>\d{1,3}(?:\.\d{1,3}){3})\s*$/mu.exec(output);
  const candidate = match?.groups?.gateway;
  if (!candidate || !parseIpv4Octets(candidate) || candidate === '0.0.0.0') {
    return null;
  }
  return candidate;
}

/** Parses `route print 0.0.0.0` output on Windows and returns the IPv4 gateway, or `null`. */
export function parseWindowsRouteOutput(output: string): string | null {
  for (const line of output.split(/\r?\n/u)) {
    const [dest, mask, candidate] = line.trim().split(/\s+/u);
    if (dest !== '0.0.0.0' || mask !== '0.0.0.0') {
      continue;
    }
    if (candidate && parseIpv4Octets(candidate) && candidate !== '0.0.0.0') {
      return candidate;
    }
  }
  return null;
}

export interface DetectDefaultGatewayDeps {
  execCommand?: (file: string, args: readonly string[]) => Promise<string>;
  platform?: NodeJS.Platform;
  readTextFile?: (filePath: string) => Promise<string>;
}

async function runCommand(file: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], {
    encoding: 'utf8',
    timeout: GATEWAY_COMMAND_TIMEOUT_MS,
  });
  return stdout;
}

/**
 * Finds the default IPv4 router (gateway) address on Linux, macOS, or Windows without third-party
 * dependencies. Returns `null` when unavailable so UPnP SSDP multicast can still run as fallback.
 */
export async function detectDefaultGateway(
  deps: DetectDefaultGatewayDeps = {},
): Promise<string | null> {
  const platform = deps.platform ?? process.platform;
  const execCommand = deps.execCommand ?? runCommand;
  const readTextFile = deps.readTextFile ?? ((filePath) => readFilePromise(filePath, 'utf8'));

  try {
    switch (platform) {
      case 'linux': {
        return parseLinuxProcNetRoute(await readTextFile('/proc/net/route'));
      }
      case 'darwin': {
        return parseMacRouteOutput(await execCommand('route', ['-n', 'get', 'default']));
      }
      case 'win32': {
        return parseWindowsRouteOutput(await execCommand('route', ['print', '0.0.0.0']));
      }
      default: {
        return null;
      }
    }
  } catch {
    return null;
  }
}
