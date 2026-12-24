import type { ClientHttp2Session } from 'node:http2';

/** How often to check, so a host that vanished is noticed within 20 seconds. */
const CHECK_INTERVAL_MS = 10_000;

/**
 * Closes `session` once its host has gone silent. A host that loses power or its network never says
 * goodbye, and without this the connection would look open for as long as nobody sends anything
 * over it.
 *
 * Each check sends a ping, HTTP/2's own "are you there?", which the host's HTTP/2 library answers by
 * itself. Any bytes that came in since the last check count as an answer too, as the ping's can be
 * stuck behind a large download on a slow line.
 */
export function closeWhenSilent(
  session: ClientHttp2Session,
  intervalMs: number = CHECK_INTERVAL_MS,
): void {
  let bytesAtLastCheck = -1;
  const timer = setInterval(() => {
    if (session.destroyed) {
      return;
    }
    const { bytesRead } = session.socket;
    if (bytesRead === bytesAtLastCheck) {
      session.destroy();
      return;
    }
    bytesAtLastCheck = bytesRead;
    session.ping(() => null);
  }, intervalMs);
  timer.unref();
  session.once('close', () => clearInterval(timer));
}
