import { generateDeviceIdentity } from '#auth';
import { Http2SyncServer } from '#transport';
import { closeWhenSilent } from '#transport/close-when-silent';
import { once } from 'node:events';
import { connect as connectHttp2 } from 'node:http2';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';

const CHECK_MS = 10;

/**
 * A host reached through a relay that can stop passing anything on while its connections stay open,
 * which is what a host that lost power looks like from here.
 */
async function startHostBehindRelay() {
  const server = await Http2SyncServer.listen({
    authorize: () => true,
    handler: (_request, response) => response.sendJson(200, {}),
    identity: generateDeviceIdentity({ commonName: 'silent-host' }),
  });
  const sockets: Socket[] = [];
  const relay = createServer((socket) => {
    const toHost = connect(server.address.port, '127.0.0.1');
    socket.pipe(toHost).pipe(socket);
    sockets.push(socket, toHost);
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  onTestFinished(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    relay.close();
    await server.close();
  });
  return {
    goSilent: () => {
      for (const socket of sockets) {
        socket.unpipe();
        socket.pause();
      }
    },
    port: (relay.address() as AddressInfo).port,
  };
}

describe('closeWhenSilent', () => {
  it('keeps an idle connection open while the host answers, and closes it once the host is silent', async () => {
    const host = await startHostBehindRelay();
    const session = connectHttp2(`https://127.0.0.1:${host.port}`, { rejectUnauthorized: false });
    onTestFinished(() => session.destroy());
    await once(session, 'connect');
    closeWhenSilent(session, CHECK_MS);

    await sleep(4 * CHECK_MS);
    expect(session.destroyed).toBe(false);

    host.goSilent();
    await once(session, 'close');
    expect(session.destroyed).toBe(true);
  });
});
