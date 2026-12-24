import { FrameTVError } from '#errors';
import { secureOrigin, TVChannel } from '#tv-channel';

/** Every model asks its owner about this app; some don't for the art app. */
const REMOTE_CONTROL_APP = 'samsung.remote.control';
/** Time for the owner to find the remote and choose Allow. */
const PERMISSION_TIMEOUT_MS = 60_000;

/**
 * Has the TV at `address` ask its owner to allow `clientName`, and returns the token to connect
 * with from then on. Nothing is controlled: connecting is what makes the TV ask.
 */
export async function askPermission({
  address,
  clientName,
  origin = secureOrigin(address),
}: {
  address: string;
  clientName: string;
  /** Where the TV listens, for tests. */
  origin?: string;
}): Promise<string> {
  const channel = await TVChannel.open({
    app: REMOTE_CONTROL_APP,
    clientName,
    isOpen: ({ event }) => event === 'ms.channel.connect',
    origin,
    timeoutMs: PERMISSION_TIMEOUT_MS,
  });
  channel.close();
  if (!channel.newToken) {
    throw new FrameTVError('not-allowed');
  }
  return channel.newToken;
}
