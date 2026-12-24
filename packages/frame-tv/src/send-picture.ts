import { FrameTVError } from '#errors';
import { connect as connectPlain, type Socket } from 'node:net';
import { finished } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { connect as connectSecure } from 'node:tls';

/** A 2022 Frame drops an encrypted connection made as soon as it says where to connect. */
const SECURE_DELAY_MS = 1000;
/** How long the TV may take no bytes before the picture is given up on. */
const STALLED_MS = 10_000;

/** Where the TV wants a picture sent, from its answer to the request to add one. */
export interface PictureDestination {
  /** Shows the TV that this is the picture it was asked about. */
  key: string;
  port: number;
  isSecure: boolean;
}

/** What goes before the picture: the length of a JSON header in four bytes, then the header. */
function pictureHeader(pictureSize: number, key: string): Buffer {
  const header = Buffer.from(
    JSON.stringify({
      fileLength: pictureSize,
      fileName: 'prism',
      fileType: 'jpg',
      num: 0,
      secKey: key,
      total: 1,
      version: '0.0.1',
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([length, header]);
}

/** Sends a JPEG to the TV at `address`, resolving once all of it has left this computer. */
export async function sendPicture(
  address: string,
  { key, port, isSecure }: PictureDestination,
  jpeg: Uint8Array,
): Promise<void> {
  if (isSecure) {
    await wait(SECURE_DELAY_MS);
  }
  // The TV signs its own certificate, so there is none to check it against; see the README.
  const socket: Socket = isSecure
    ? connectSecure({ host: address, port, rejectUnauthorized: false })
    : connectPlain({ host: address, port });
  socket.setTimeout(STALLED_MS, () => socket.destroy(new Error('The TV stopped taking bytes.')));
  socket.write(pictureHeader(jpeg.byteLength, key));
  socket.end(jpeg);
  try {
    await finished(socket, { readable: false });
  } catch (error) {
    throw new FrameTVError('unreachable', { cause: error });
  }
}
