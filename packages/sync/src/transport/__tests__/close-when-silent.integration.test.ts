import { generateDeviceIdentity } from '#auth';
import { Http2SyncServer } from '#transport';
import { closeWhenSilent } from '#transport/close-when-silent';
import { once } from 'node:events';
import { type ClientHttp2Session, connect } from 'node:http2';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

const CHECK_INTERVAL_MS = 10_000;

async function connectToHost(): Promise<ClientHttp2Session> {
  const server = await Http2SyncServer.listen({
    authorize: () => true,
    handler: (_request, response) => response.sendJson(200, {}),
    identity: generateDeviceIdentity({ commonName: 'silent-host' }),
  });
  const session = connect(`https://127.0.0.1:${server.address.port}`, {
    rejectUnauthorized: false,
  });
  onTestFinished(async () => {
    session.destroy();
    await server.close();
  });
  await once(session, 'connect');
  return session;
}

/** Runs one check, then waits for the host's real answer to its ping, however long that takes. */
async function checkAndWaitForAnswer(session: ClientHttp2Session): Promise<void> {
  const { bytesRead } = session.socket;
  vi.advanceTimersByTime(CHECK_INTERVAL_MS);
  while (!session.destroyed && session.socket.bytesRead === bytesRead) {
    // oxlint-disable-next-line no-await-in-loop -- each turn lets the connection read what came in
    await nextTurn();
  }
}

describe('closeWhenSilent', () => {
  it('keeps an idle connection open while the host answers, and closes it once an answer is missing', async () => {
    const session = await connectToHost();
    // Only the check's own timer is faked: the connection is real and needs the real ones.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    closeWhenSilent(session);

    await checkAndWaitForAnswer(session);
    await checkAndWaitForAnswer(session);
    await checkAndWaitForAnswer(session);
    expect(session.destroyed).toBe(false);

    // Two checks in a row, with no time for an answer to arrive between them.
    vi.advanceTimersByTime(2 * CHECK_INTERVAL_MS);
    expect(session.destroyed).toBe(true);
  });
});
