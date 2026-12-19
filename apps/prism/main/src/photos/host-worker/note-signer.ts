import type { NoteSigner } from '@prism/catalog';
import { readFile } from 'node:fs/promises';
import { nonEmpty, object, parse, pipe, string } from 'valibot';

/** The parts of this computer's identity file that sign notes; see `HostStore`. */
const SigningIdentitySchema = object({
  deviceId: pipe(string(), nonEmpty()),
  privateKeyPem: pipe(string(), nonEmpty()),
  publicKeyDerBase64: pipe(string(), nonEmpty()),
});

/**
 * Reads how this computer signs its notes from its identity file: its device ID and the key it
 * paired with, which the primary host checks each note against.
 */
export async function readNoteSigner(identityFile: string): Promise<NoteSigner> {
  const identity = parse(SigningIdentitySchema, JSON.parse(await readFile(identityFile, 'utf8')));
  return {
    deviceId: identity.deviceId,
    privateKeyPem: identity.privateKeyPem,
    publicKeyDer: Buffer.from(identity.publicKeyDerBase64, 'base64'),
  };
}
