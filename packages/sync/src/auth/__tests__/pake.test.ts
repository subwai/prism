/* oxlint-disable no-bitwise -- Verifying Curve25519 quadratic residues uses bit operations. */
import {
  closePairingWindow,
  consumePairingWindow,
  finishClientPake,
  generateDeviceIdentity,
  generatePairingCode,
  getPairingWindowStatus,
  mapToCurve25519,
  normalizePairingCode,
  openPairingWindow,
  recordPairingFailure,
  respondHostPake,
  startClientPake,
  verifyHostPake,
} from '#auth';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const FIELD_PRIME = (1n << 255n) - 19n;
const MONTGOMERY_A = 486_662n;

function decodeLittleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = 0; index < bytes.length; index += 1) {
    value |= BigInt(bytes[index] ?? 0) << BigInt(index * 8);
  }
  return value;
}

function modPow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let current = ((base % FIELD_PRIME) + FIELD_PRIME) % FIELD_PRIME;
  let remaining = exponent;
  while (remaining > 0n) {
    if ((remaining & 1n) === 1n) {
      result = (result * current) % FIELD_PRIME;
    }
    current = (current * current) % FIELD_PRIME;
    remaining >>= 1n;
  }
  return result;
}

describe('CPace PAKE pairing bound to host fingerprint', () => {
  const host = generateDeviceIdentity({ commonName: 'real-host' });
  const client = generateDeviceIdentity({ commonName: 'mac-client' });
  const fakeHost = generateDeviceIdentity({ commonName: 'mitm-host' });

  it('always maps seeds onto valid Curve25519 Montgomery u-coordinates', () => {
    for (let trial = 0; trial < 20; trial += 1) {
      const pointBytes = mapToCurve25519(randomBytes(32));
      expect(pointBytes).toHaveLength(32);
      const uCoord = decodeLittleEndian(pointBytes);
      const rhs = (uCoord ** 3n + MONTGOMERY_A * uCoord ** 2n + uCoord) % FIELD_PRIME;
      const legendre = modPow(rhs, (FIELD_PRIME - 1n) >> 1n);
      expect(rhs === 0n || legendre === 1n).toBe(true);
    }
  });

  it('succeeds with a matching pairing code (ignoring hyphens, spaces, and case)', () => {
    const code = generatePairingCode();
    const typedCode = `  ${code.toLowerCase().replace('-', ' ')}  `;

    const clientStep = startClientPake({
      clientFingerprint: client.fingerprint,
      code: typedCode,
      hostFingerprint: host.fingerprint,
    });
    const hostStep = respondHostPake({
      clientFingerprint: client.fingerprint,
      clientMessage: clientStep.message,
      code,
      hostFingerprint: host.fingerprint,
    });
    expect(hostStep.kind).toBe('ok');
    if (hostStep.kind !== 'ok') {
      return;
    }

    const clientVerify = finishClientPake({
      hostConfirmMac: hostStep.hostConfirmMac,
      hostMessage: hostStep.message,
      state: clientStep.state,
    });
    expect(clientVerify.kind).toBe('verified');
    if (clientVerify.kind !== 'verified') {
      return;
    }

    const hostVerify = verifyHostPake({
      clientConfirmMac: clientVerify.clientConfirmMac,
      state: hostStep.state,
    });
    expect(hostVerify).toEqual({ kind: 'verified' });
  });

  it('fails when the pairing code is wrong', () => {
    const hostCode = 'K7M9-P4X2';
    const wrongCode = 'K7M9-P4X3';

    const clientStep = startClientPake({
      clientFingerprint: client.fingerprint,
      code: wrongCode,
      hostFingerprint: host.fingerprint,
    });
    const hostStep = respondHostPake({
      clientFingerprint: client.fingerprint,
      clientMessage: clientStep.message,
      code: hostCode,
      hostFingerprint: host.fingerprint,
    });
    expect(hostStep.kind).toBe('ok');
    if (hostStep.kind !== 'ok') {
      return;
    }

    const clientVerify = finishClientPake({
      hostConfirmMac: hostStep.hostConfirmMac,
      hostMessage: hostStep.message,
      state: clientStep.state,
    });
    expect(clientVerify.kind).toBe('failed');

    // Even if a client blindly replies with forged bytes, the host rejects them too.
    expect(
      verifyHostPake({
        clientConfirmMac: randomBytes(32),
        state: hostStep.state,
      }).kind,
    ).toBe('failed');
  });

  it('blocks a relay/MITM attack when a fake host has a different TLS key fingerprint', () => {
    const code = 'ABCD-EF23';

    // Client connects to fakeHost over TLS, so it binds its PAKE to fakeHost's fingerprint.
    const clientStep = startClientPake({
      clientFingerprint: client.fingerprint,
      code,
      hostFingerprint: fakeHost.fingerprint,
    });

    // fakeHost relays the client's message to the real host, which binds to real host's fingerprint.
    const realHostStep = respondHostPake({
      clientFingerprint: client.fingerprint,
      clientMessage: clientStep.message,
      code,
      hostFingerprint: host.fingerprint,
    });
    expect(realHostStep.kind).toBe('ok');
    if (realHostStep.kind !== 'ok') {
      return;
    }

    // Even when fakeHost forwards the real host's reply verbatim, client verification fails.
    const clientVerify = finishClientPake({
      hostConfirmMac: realHostStep.hostConfirmMac,
      hostMessage: realHostStep.message,
      state: clientStep.state,
    });
    expect(clientVerify.kind).toBe('failed');
  });

  it('rejects malformed or all-zero PAKE messages', () => {
    const zeroReply = respondHostPake({
      clientFingerprint: client.fingerprint,
      clientMessage: new Uint8Array(32),
      code: 'ABCD-2345',
      hostFingerprint: host.fingerprint,
    });
    expect(zeroReply.kind).toBe('invalid-message');

    const shortReply = respondHostPake({
      clientFingerprint: client.fingerprint,
      clientMessage: new Uint8Array(16),
      code: 'ABCD-2345',
      hostFingerprint: host.fingerprint,
    });
    expect(shortReply.kind).toBe('invalid-message');
  });
});

describe('pairing codes and pairing window state', () => {
  it('generates unambiguous codes and normalizes user input', () => {
    const code = generatePairingCode();
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/u);
    expect(normalizePairingCode(' ab-cd 2345 ')).toBe('ABCD2345');
  });

  it('enforces expiry, max-attempt lockout, single-use consumption, and manual close', () => {
    const startMs = 1_700_000_000_000;
    const windowState = openPairingWindow({
      maxAttempts: 3,
      nowMs: startMs,
      role: 'owner',
      ttlMs: 60_000,
    });

    expect(getPairingWindowStatus(windowState, startMs + 59_999)).toBe('open');
    expect(getPairingWindowStatus(windowState, startMs + 60_000)).toBe('expired');

    const fail1 = recordPairingFailure(windowState, startMs + 1000);
    const fail2 = recordPairingFailure(fail1, startMs + 2000);
    expect(getPairingWindowStatus(fail2, startMs + 2000)).toBe('open');

    const fail3 = recordPairingFailure(fail2, startMs + 3000);
    expect(fail3.failedAttempts).toBe(3);
    expect(getPairingWindowStatus(fail3, startMs + 3000)).toBe('locked');

    const consumed = consumePairingWindow(windowState, startMs + 1000);
    expect(getPairingWindowStatus(consumed, startMs + 1000)).toBe('consumed');

    const closed = closePairingWindow(windowState);
    expect(getPairingWindowStatus(closed, startMs + 1000)).toBe('closed');
  });
});
